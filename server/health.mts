// The Health page's checks (issue #69). Each source answers one or more rows of shared/health.mts in plain
// language, with at most one action, and never takes longer than DEADLINE_MS: a source that doesn't answer in time turns
// into a "didn't answer" row instead of holding the page. The sources only read what the gateway already has (service
// state, T3's config, the providers' list, push, remote access); nothing here starts a provider or touches T3's data.
import { mayRun } from "./binaries.mts";
import { CLI_SPECS } from "./providers-cli.mts";
import { searchCommand, type CommandSearch } from "./health-path.mts";
import { checkT3, type T3Range } from "./t3-compat.mts";
import type { Provider } from "./providers.mts";
import type { AddressReport } from "./portless.mts"; // The name (issue #88)
import type { CheckpointEntry, HealthAction, HealthCheck, HealthReport } from "../shared/health.mts";
import { twinNames, type TwinState } from "./loopback-twin.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { formatDate } from "../shared/i18n/index.mts";
import { ownerLocale, tr } from "./owner-language.mts";
import { setAsideChecks, type SetAsideFile } from "./health-aside.mts";
import type { FoundAbove } from "./above-folders.mts";
import { STARTED_EMPTY, type StartedEmpty } from "./keys-kept.mts";
import type { MessageKey } from "../shared/i18n/index.mts";
import path from "node:path";

/** How long one source may take before its rows say it didn't answer. */
export const DEADLINE_MS = 5000;

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Rejects with `label` when `work` takes longer than `ms`. The work itself is left to finish (or fail) on its own. */
export function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error(tr("hl.deadline", { label, seconds: ms / 1000 })), { timedOut: true })),
      ms,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export type ServiceReport = {
  /** This process was started by the service manager (`KINBOT_SERVICE=1`). */
  managed: boolean;
  /** The service's file is there. */
  installed: boolean;
  /** Linux: the user's services keep running after they sign out. null when it can't be told. */
  linger: boolean | null;
  /** launchd's own words on a Mac, empty elsewhere. */
  detail: string;
};

export type AccessReport = {
  password?: { set?: boolean };
  tailscale?: { enabled?: boolean; serving?: boolean; url?: string | null; error?: string };
  tunnel?: { enabled?: boolean; url?: string | null; error?: string | null };
};

export type SourceDeps = {
  home: string;
  platform: NodeJS.Platform;
  /** The PATH this gateway runs with: what a service was installed with, which is all a service ever sees. */
  servicePath: () => string;
  env?: NodeJS.ProcessEnv;
  service: () => Promise<ServiceReport>;
  /** T3's `server.getConfig`; rejects when T3 doesn't answer. */
  t3Config: () => Promise<{ environment?: { serverVersion?: unknown } } | null | undefined>;
  t3Range: T3Range | null;
  version: string;
  providers: () => Promise<Provider[]>;
  /** How many devices get notifications; rejects when the push keys can't be read. */
  push: () => Promise<{ devices: number }>;
  access: () => Promise<AccessReport>;
  /** The name https://kinbot.localhost: set up or not, and whether its proxy and route work. Absent: no row. */
  address?: () => Promise<AddressReport>;
  /** The other address `localhost` means, whether this gateway holds it (#245). */
  localhost?: () => { state: TwinState; port: number; host: string; profile: string | null };
  /** Whether the file may be named in a fix: while bots are isolated, only one no bot can change. */
  mayUse?: (file: string) => boolean;
};

const guide = (label: string, steps: string[]): Pick<HealthCheck, "action" | "guide"> => ({
  action: { id: "guide", label },
  guide: steps,
});

export async function serviceChecks(d: SourceDeps): Promise<HealthCheck[]> {
  const s = await d.service();
  const base = { id: "service", group: "kinbot", title: tr("healthPage.service") } as const;
  const detail = [s.detail, tr(s.managed ? "hl.byHandNo" : "hl.byHandYes")].filter(Boolean).join(" · ");
  if (!s.managed && !s.installed)
    return [
      {
        ...base,
        state: "warn",
        message: tr("hl.runWindow", { product: PRODUCT_NAME }),
        detail,
        ...guide(tr("hl.showMe"), [
          tr("hl.openTerminal"),
          tr("hl.run", { command: "kinbot service install" }),
          tr("hl.startsItself", { product: PRODUCT_NAME }),
        ]),
      },
    ];
  if (!s.managed)
    return [
      {
        ...base,
        state: "warn",
        message: tr("hl.byHandCopy", { product: PRODUCT_NAME }),
        detail,
        ...guide(tr("hl.showMe"), [tr("hl.closeCopy"), tr("hl.run", { command: "kinbot service restart" })]),
      },
    ];
  if (d.platform === "linux" && s.linger === false)
    return [
      {
        ...base,
        state: "warn",
        message: tr("hl.stopsOnSignOut", { product: PRODUCT_NAME }),
        detail,
        ...guide(tr("hl.showMe"), [
          tr("hl.openTerminal"),
          tr("hl.run", { command: "loginctl enable-linger $USER" }),
          tr("hl.keepWorking"),
        ]),
      },
    ];
  return [{ ...base, state: "ok", message: tr("hl.runsAndStarts", { product: PRODUCT_NAME }), detail }];
}

export async function t3Checks(d: SourceDeps): Promise<HealthCheck[]> {
  const base = { id: "t3", group: "kinbot", title: tr("words.engine") } as const;
  let version: string | null;
  try {
    const served = (await d.t3Config())?.environment?.serverVersion;
    version = typeof served === "string" ? served : null;
  } catch (error) {
    const restart =
      d.platform === "linux"
        ? "systemctl --user restart t3code"
        : d.platform === "darwin"
          ? "t3 service restart"
          : tr("hl.openT3App");
    return [
      {
        ...base,
        state: "problem",
        message: tr("hl.t3Unreachable", { product: PRODUCT_NAME }),
        detail: why(error),
        ...guide(tr("hl.showMe"), [
          d.platform === "win32" ? restart : tr("hl.openRun", { command: restart }),
          tr("hl.fewSeconds"),
        ]),
      },
    ];
  }
  const range = checkT3(d.t3Range, version, d.version);
  if (!range.ok)
    return [
      {
        ...base,
        state: "warn",
        message: range.reason,
        detail: `T3 Code ${version}`,
        ...guide(tr("hl.showMe"), [tr("hl.updateT3"), tr("hl.thenCheck")]),
      },
    ];
  return [
    {
      ...base,
      state: "ok",
      message: version ? tr("hl.t3Version", { version }) : tr("hl.t3Connected"),
      detail: version ? `T3 Code ${version}` : undefined,
    },
  ];
}

/** The command each provider's driver is run by. Only what Kinbot can sign in or install itself is known. */
const commandOf = (driver: string): string | null => CLI_SPECS[driver]?.bin ?? null;

const folderName = (dir: string, home: string) =>
  dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}` : dir;

function providerCheck(provider: Provider, search: CommandSearch | null, d: SourceDeps): HealthCheck {
  const base = { id: `provider:${provider.id}`, group: "providers", title: provider.name } as const;
  const command = commandOf(provider.driver);
  const mayUse = d.mayUse ?? mayRun;
  // The command is where a terminal finds it and the service doesn't: say exactly that, with the one folder to add.
  if (search?.kind === "elsewhere" && command) {
    const folder = folderName(search.dir, d.home);
    if (!mayUse(search.file))
      return {
        ...base,
        state: "problem",
        message: tr("hl.pvLocked", { name: provider.name, folder, product: PRODUCT_NAME }),
        detail: tr("hl.pvLockedDetail", { file: search.file, product: PRODUCT_NAME, command }),
      };
    const message = tr("hl.pvElsewhere", { name: provider.name, command, folder, product: PRODUCT_NAME });
    const detail = tr("hl.pvElsewhereDetail", { file: search.file, path: d.servicePath() });
    // Windows' service starts from a script the installer writes: the way to change its PATH is to write it again.
    if (d.platform === "win32")
      return {
        ...base,
        state: "problem",
        message,
        detail,
        ...guide(tr("hl.showMe"), [
          tr("hl.pvWinOpen", { command }),
          tr("hl.run", { command: "kinbot service install" }),
          tr("hl.pvWinThen", { product: PRODUCT_NAME }),
        ]),
      };
    return {
      ...base,
      state: "problem",
      message,
      detail,
      action: {
        id: "fix-path",
        label: tr("hl.addFolder"),
        param: search.dir,
        confirm: tr("hl.addFolderConfirm", { product: PRODUCT_NAME, folder }),
      },
    };
  }
  if (!provider.installed) {
    const can = provider.canInstall || (provider.task === null && CLI_SPECS[provider.driver]?.install);
    return {
      ...base,
      state: "problem",
      message: tr("hl.pvMissing", { name: provider.name }),
      detail: provider.message ?? undefined,
      ...(can
        ? { action: { id: "install", label: tr("hl.install"), param: provider.id } satisfies HealthAction }
        : guide(tr("hl.showMe"), [tr("hl.pvInstallSteps", { name: provider.name })])),
    };
  }
  if (!provider.signedIn && provider.auth !== "unknown")
    return {
      ...base,
      state: "problem",
      message: tr("hl.pvNotSignedIn", { name: provider.name }),
      detail: provider.message ?? undefined,
      action: { id: "sign-in", label: tr("hl.signIn"), param: provider.id },
    };
  if (provider.status === "error" || provider.status === "warning")
    return {
      ...base,
      state: "warn",
      message: provider.message
        ? provider.message.replace(/\s+/g, " ").trim()
        : tr("hl.pvOff", { name: provider.name }),
      detail: tr("hl.t3Says", { status: provider.status }),
      action: { id: "open-providers", label: tr("hl.openProviders") },
    };
  const who = provider.account?.email ?? provider.account?.label;
  return {
    ...base,
    state: "ok",
    message: who ? tr("hl.pvReadyAs", { name: provider.name, who }) : tr("hl.pvReady", { name: provider.name }),
    detail: provider.version ? tr("hl.version", { version: provider.version }) : undefined,
  };
}

export async function providerChecks(d: SourceDeps): Promise<HealthCheck[]> {
  const all = await d.providers();
  const enabled = all.filter((provider) => provider.enabled);
  if (!enabled.length)
    return [
      {
        id: "providers",
        group: "providers",
        title: tr("healthPage.providers"),
        state: "problem",
        message: all.length ? tr("hl.providersOff") : tr("hl.providersNone"),
        action: { id: "open-providers", label: tr("hl.openProviders") },
      },
    ];
  const servicePath = d.servicePath();
  return enabled.map((provider) => {
    const command = commandOf(provider.driver);
    const search = command
      ? searchCommand(command, { servicePath, home: d.home, platform: d.platform, env: d.env })
      : null;
    return providerCheck(provider, search, d);
  });
}

export async function pushChecks(d: SourceDeps): Promise<HealthCheck[]> {
  const base = { id: "push", group: "reach", title: tr("words.notifications") } as const;
  try {
    const { devices } = await d.push();
    if (!devices)
      return [
        {
          ...base,
          // Nothing reaches you outside the app: a ✓ here would contradict the sentence and the "Set up" beside it.
          state: "warn",
          message: tr("hl.pushNone"),
          action: { id: "open-notifications", label: tr("hl.setUp") },
        },
      ];
    return [
      {
        ...base,
        state: "ok",
        message: tr("hl.pushDevices", { count: devices }),
      },
    ];
  } catch (error) {
    return [
      {
        ...base,
        state: "problem",
        message: tr("hl.pushBroken"),
        detail: why(error),
        action: { id: "open-notifications", label: tr("hl.openNotifications") },
      },
    ];
  }
}

export async function remoteChecks(d: SourceDeps): Promise<HealthCheck[]> {
  const base = { id: "remote", group: "reach", title: tr("healthPage.remote") } as const;
  const access = await d.access();
  const tunnel = access.tunnel;
  const tailscale = access.tailscale;
  const open: HealthAction = { id: "open-remote", label: tr("hl.openAccess") };
  if (tunnel?.enabled && (!tunnel.url || tunnel.error))
    return [
      {
        ...base,
        state: "problem",
        message: tr("hl.tunnelBroken"),
        detail: tunnel.error ?? undefined,
        action: open,
      },
    ];
  if (tailscale?.enabled && tailscale.serving === false)
    return [
      {
        ...base,
        state: "warn",
        message: tr("hl.tailscaleOff"),
        detail: tailscale.error,
        action: open,
      },
    ];
  if (tunnel?.enabled || tailscale?.enabled)
    return [
      {
        ...base,
        state: "ok",
        message: tr(tunnel?.enabled ? "hl.remoteCloudflare" : "hl.remoteTailscale", { product: PRODUCT_NAME }),
        detail: tunnel?.url ?? tailscale?.url ?? undefined,
      },
    ];
  return [
    {
      ...base,
      // Off is a fine choice, and the default: a muted mark, never counted as something to look at.
      state: "optional",
      message: tr("hl.onlyHere", { product: PRODUCT_NAME }),
      action: { id: "open-remote", label: tr("hl.setUp") },
    },
  ];
}

/**
 * The name `https://kinbot.localhost` (issue #88). Not set up is a fine choice, so it is a muted row, never counted. Set up but
 * not working is a warning, and says which part broke and that the old address still opens Kinbot.
 */
/** (#245) Only a problem has a row: another program could be handed the sign-in of whoever opens Kinbot by `localhost`. */
export async function localhostChecks(d: SourceDeps): Promise<HealthCheck[]> {
  const at = d.localhost?.();
  if (at?.state !== "taken") return [];
  const { other, own } = twinNames(at.host);
  const values = { product: PRODUCT_NAME, port: String(at.port), other };
  return [
    {
      id: "localhost",
      group: "reach",
      title: "localhost",
      state: "problem",
      message: at.profile
        ? tr("hl.localhostTakenProfile", { ...values, profile: at.profile })
        : tr("hl.localhostTaken", { ...values, address: `http://${own}:${at.port}` }),
      ...guide(tr("hl.showMe"), [
        tr("hl.openTerminal"),
        tr("hl.run", {
          command:
            d.platform === "win32" ? `netstat -ano | findstr :${at.port}` : `lsof -nP -i :${at.port} -sTCP:LISTEN`,
        }),
        tr("hl.localhostClose", { product: PRODUCT_NAME }),
        tr("hl.localhostWait"),
      ]),
    },
  ];
}

export async function addressChecks(d: SourceDeps): Promise<HealthCheck[]> {
  if (!d.address) return [];
  const base = { id: "address", group: "reach", title: tr("healthPage.address") } as const;
  const a = await d.address();
  if (!a.configured)
    return [
      {
        ...base,
        state: "optional",
        message: tr("hl.addrPlain", { product: PRODUCT_NAME, fallback: a.fallback }),
        action: { id: "guide", label: tr("hl.howToSetUp") },
        guide: [
          tr("hl.openTerminal"),
          tr("hl.type", { command: "kinbot address setup" }),
          tr("hl.addrPassword"),
          tr("hl.addrSafe", { product: PRODUCT_NAME, fallback: a.fallback }),
        ],
      },
    ];
  if (a.ready)
    return [
      {
        ...base,
        state: "ok",
        message: tr("hl.addrReady", { product: PRODUCT_NAME, url: a.url ?? "", fallback: a.fallback }),
        detail: a.routes.join(", ") || undefined,
      },
    ];
  const cause =
    a.proxy !== "running"
      ? tr("hl.causeProxy")
      : a.trusted === false
        ? tr("hl.causeCert")
        : a.route === "elsewhere"
          ? tr("hl.causeElsewhere")
          : a.route === "missing"
            ? tr("hl.causeMissing", { product: PRODUCT_NAME })
            : tr("hl.causeUnknown");
  return [
    {
      ...base,
      state: "warn",
      message: tr("hl.addrBroken", {
        url: a.url ?? "https://kinbot.localhost",
        cause,
        product: PRODUCT_NAME,
        fallback: a.fallback,
      }),
      detail: `proxy: ${a.proxy}, certificate: ${a.trusted === null ? "unknown" : a.trusted ? "trusted" : "not trusted"}, name: ${a.route}`,
      action: { id: "guide", label: tr("hl.howToFix") },
      guide: [
        tr("hl.openTerminal"),
        tr("hl.type", { command: "kinbot doctor" }),
        tr("hl.setupAgain", { command: "kinbot address setup" }),
      ],
    },
  ];
}

export type BackupReport = {
  /** The data folder and the keys' folder. */
  folders: string[];
  /** When the copies of the keys in the data folder go; null when they aren't about to. */
  soon: number | null;
};

/**
 * (#170) The keys live outside the data folder. In the week before their old copies leave it, the row is a warning that also
 * waits in Needs you: from then on a backup of the data folder alone opens no saved password.
 */
export function backupChecks(report: BackupReport | null): HealthCheck[] {
  if (!report) return [];
  const base = { id: "backup", group: "data", title: tr("health.backup.title") } as const;
  const action: HealthAction = { id: "guide", label: tr("health.backup.show") };
  const [data, keys] = report.folders;
  const steps = [tr("health.backup.data", { folder: data }), tr("health.backup.keys", { folder: keys })];
  if (report.soon === null)
    return [{ ...base, state: "ok", message: tr("health.backup.ok"), detail: steps.join("\n") }];
  return [
    {
      ...base,
      state: "warn",
      message: tr("health.backup.soon", { date: formatDate(ownerLocale(), report.soon) }),
      action,
      guide: [...steps, tr("health.backup.why")],
      needsYou: true,
    },
  ];
}

export type FoldersReport = {
  keysDir: string;
  /** (#162) What the keys' folder lost when it had to start again (keys-kept.mts), or null. */
  lost: StartedEmpty | null;
  /** (#175) Copies of hidden folders and files a bot can read (leftovers.mts); only while bots are isolated. */
  leftovers: string[];
  /** Damaged files that had to start again (health-aside.mts). */
  setAside?: SetAsideFile[];
  /** Files above the bots' folders that their sessions read or run (`findAbove`). */
  above?: { planted: FoundAbove[]; yours: FoundAbove[] };
  /** (#280) Bots whose folder is the home folder, or holds it. */
  homeBots?: { name: string; folder: string }[];
};

/** The words for each file of the keys' folder that Health can name; any other is named by its file. */
const KEY_WORDS: Record<string, MessageKey> = {
  "access.json": "health.keys.what.access",
  "push.json": "health.keys.what.push",
  "account.db": "health.keys.what.account",
  "session-secret": "health.keys.what.sessions",
  "device-secret": "health.keys.what.sessions",
  "approval-rules.json": "health.keys.what.rules",
  "approval-decisions.json": "health.keys.what.rules",
  "bot-settings.json": "health.keys.what.bots",
  "container-access.json": "health.keys.what.containers",
  "accepted-repo-runs.json": "health.keys.what.repos",
  "router.json": "health.keys.what.router",
  "voice-service.json": "health.keys.what.voice",
  "vault-key": "health.keys.what.vault",
  "secrets.env": "health.keys.what.secrets",
};

const aboveLines = (found: FoundAbove[]) =>
  found.map(({ file, does }) => tr(does === "runs" ? "health.above.runs" : "health.above.obeyed", { file }));

/** (#162, #175) The keys' folder that started again without what it had, and the copies of hidden folders a bot can read. */
export function foldersChecks(report: FoldersReport | null): HealthCheck[] {
  if (!report) return [];
  const rows: HealthCheck[] = [];
  const { lost, keysDir } = report;
  if (lost) {
    const all = lost.lost.includes("*");
    const name = (file: string) => {
      const key = KEY_WORDS[path.basename(file)];
      return key ? tr(key) : file;
    };
    const what = [...new Set(all ? Object.values(KEY_WORDS).map((key) => tr(key)) : lost.lost.map(name))];
    rows.push({
      id: "keys-lost",
      group: "data",
      title: tr("health.keys.title"),
      state: "warn",
      message: tr(lost.why === "moved" ? "health.keys.moved" : "health.keys.repaired", {
        date: formatDate(ownerLocale(), Date.parse(lost.at)),
      }),
      detail: keysDir,
      action: { id: "guide", label: tr("health.keys.show") },
      guide: [
        tr(all ? "health.keys.allGone" : "health.keys.someGone"),
        ...what,
        ...(lost.from
          ? [tr("health.keys.from", { folder: lost.from, keys: keysDir })]
          : [tr("health.keys.back", { keys: keysDir })]),
        tr("health.keys.done", { file: path.join(keysDir, STARTED_EMPTY) }),
      ],
      needsYou: true,
    });
  }
  rows.push(...setAsideChecks(report.setAside ?? []));
  if (report.leftovers.length)
    rows.push({
      id: "hidden-copies",
      group: "data",
      title: tr("health.copies.title"),
      state: "warn",
      message: tr("health.copies.message", { count: report.leftovers.length }),
      action: { id: "guide", label: tr("health.copies.show") },
      guide: [...report.leftovers, tr("health.copies.how")],
      needsYou: true,
    });
  const { homeBots = [] } = report;
  if (homeBots.length)
    rows.push({
      id: "home-bots",
      group: "data",
      title: tr("health.home.title"),
      state: "warn",
      message: tr("health.home.message", {
        count: homeBots.length,
        names: homeBots.map(({ name }) => name).join(", "),
      }),
      action: { id: "guide", label: tr("health.home.show") },
      guide: [
        ...homeBots.map(({ name, folder }) => `${name}: ${folder}`),
        tr("health.home.back", { action: tr("botsPage.plainProject") }),
        tr("health.home.again", { action: tr("adoptUi.title") }),
      ],
      needsYou: true,
    });
  const { planted = [], yours = [] } = report.above ?? {};
  if (planted.length)
    rows.push({
      id: "files-above",
      group: "data",
      title: tr("health.above.title"),
      state: "warn",
      message: tr("health.above.message", { count: planted.length, product: PRODUCT_NAME }),
      action: { id: "guide", label: tr("health.above.show") },
      guide: [...aboveLines(planted), tr("health.above.how", { product: PRODUCT_NAME })],
      needsYou: true,
    });
  // They may well be the owner's own: said once, never as something wrong.
  if (yours.length)
    rows.push({
      id: "files-above-yours",
      group: "data",
      title: tr("health.above.yoursTitle"),
      state: "optional",
      message: tr("health.above.yours", { count: yours.length }),
      action: { id: "guide", label: tr("health.above.show") },
      guide: aboveLines(yours),
    });
  return rows;
}

export type Source = {
  /** The ids this source answers for; `provider:` and `data-` prefixes cover a family. */
  owns: (id: string) => boolean;
  title: string;
  run: () => Promise<HealthCheck[]>;
  /** What its rows say when `run` fails or is late. */
  fallback: (error: unknown) => HealthCheck[];
};

/** A row that says the source didn't answer, in the words of its own title. */
export function unanswered(base: Pick<HealthCheck, "id" | "group" | "title">, error: unknown): HealthCheck {
  const late = (error as { timedOut?: boolean })?.timedOut === true;
  return {
    ...base,
    state: "warn",
    message: late ? tr("hl.late", { title: base.title }) : tr("hl.couldnt", { title: base.title }),
    detail: why(error),
    action: { id: "recheck", label: tr("words.checkAgain") },
  };
}

export function createHealth({
  sources,
  checkpoints,
  deadlineMs = DEADLINE_MS,
  ttlMs = 10_000,
  now = () => Date.now(),
}: {
  sources: Source[];
  checkpoints: () => CheckpointEntry[];
  deadlineMs?: number;
  /** A report this young answers a request that didn't ask for a fresh one. */
  ttlMs?: number;
  now?: () => number;
}) {
  let cached: { at: number; report: HealthReport } | null = null;
  let inflight: Promise<HealthReport> | null = null;

  // A source that hangs is asked once, not once for every poll: a later request waits on the call already running (and gets
  // its own "didn't answer" at its own deadline) instead of piling up another one beside it.
  const running = new Map<Source, Promise<HealthCheck[]>>();
  const runSource = async (source: Source): Promise<HealthCheck[]> => {
    let work = running.get(source);
    if (!work) {
      work = source.run();
      running.set(source, work);
      const done = () => {
        if (running.get(source) === work) running.delete(source);
      };
      work.then(done, done);
    }
    try {
      return await withDeadline(work, deadlineMs, source.title);
    } catch (error) {
      return source.fallback(error);
    }
  };

  async function build(): Promise<HealthReport> {
    const rows = (await Promise.all(sources.map(runSource))).flat();
    return { at: new Date(now()).toISOString(), checks: rows, checkpoints: checkpoints() };
  }

  return {
    /** Every check, all at once, each with its own deadline: the slowest source decides how long this takes, never more than the deadline. */
    async report({ fresh = false }: { fresh?: boolean } = {}): Promise<HealthReport> {
      if (!fresh && cached && now() - cached.at < ttlMs) return cached.report;
      inflight ??= build()
        .then((report) => {
          cached = { at: now(), report };
          return report;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
    /** One row (a provider's, a size), asked now. Null for an id no source owns. */
    async check(id: string): Promise<HealthCheck | null> {
      const source = sources.find((candidate) => candidate.owns(id));
      if (!source) return null;
      const rows = await runSource(source);
      const row = rows.find((candidate) => candidate.id === id) ?? null;
      // The cached report follows, so the brand's link and Needs you agree with the row that was just asked.
      if (row && cached) {
        cached = {
          at: cached.at,
          report: {
            ...cached.report,
            checks: cached.report.checks.map((old) => (old.id === id ? row : old)),
            checkpoints: checkpoints(),
          },
        };
      }
      return row;
    },
    /** Forget what was cached: an action just changed something. */
    forget() {
      cached = null;
    },
  };
}

export type Health = ReturnType<typeof createHealth>;
