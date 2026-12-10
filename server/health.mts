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
import { localhostTakenMessage, type TwinState } from "./loopback-twin.mts";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { formatDate } from "../shared/i18n/index.mts";
import { ownerLocale, tr } from "./owner-language.mts";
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
      () => reject(Object.assign(new Error(`${label} didn't answer in ${ms / 1000} seconds`), { timedOut: true })),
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
  const base = { id: "service", group: "kinbot", title: `${PRODUCT_NAME} in the background` } as const;
  const detail = [s.detail, `Started by hand: ${s.managed ? "no" : "yes"}`].filter(Boolean).join(" · ");
  if (!s.managed && !s.installed)
    return [
      {
        ...base,
        state: "warn",
        message: `${PRODUCT_NAME} is running in a window. It stops when you close it, and your bots stop with it.`,
        detail,
        ...guide("Show me how", [
          "Open a terminal.",
          `Run: kinbot service install`,
          `${PRODUCT_NAME} then starts by itself whenever you sign in.`,
        ]),
      },
    ];
  if (!s.managed)
    return [
      {
        ...base,
        state: "warn",
        message: `${PRODUCT_NAME}'s background service is installed, but this copy was started by hand.`,
        detail,
        ...guide("Show me how", ["Close this copy.", "Run: kinbot service restart"]),
      },
    ];
  if (d.platform === "linux" && s.linger === false)
    return [
      {
        ...base,
        state: "warn",
        message: `${PRODUCT_NAME} runs in the background, but it stops when you sign out of this computer.`,
        detail,
        ...guide("Show me how", [
          "Open a terminal.",
          "Run: loginctl enable-linger $USER",
          "Your bots then keep working after you sign out.",
        ]),
      },
    ];
  return [{ ...base, state: "ok", message: `${PRODUCT_NAME} runs in the background and starts by itself.`, detail }];
}

export async function t3Checks(d: SourceDeps): Promise<HealthCheck[]> {
  const base = { id: "t3", group: "kinbot", title: "T3 Code" } as const;
  let version: string | null;
  try {
    const served = (await d.t3Config())?.environment?.serverVersion;
    version = typeof served === "string" ? served : null;
  } catch (error) {
    const restart =
      d.platform === "linux"
        ? "systemctl --user restart t3code"
        : d.platform === "darwin"
          ? "t3 service status"
          : "Open the T3 Code app";
    return [
      {
        ...base,
        state: "problem",
        message: `${PRODUCT_NAME} can't reach T3 Code, so your bots can't work right now.`,
        detail: why(error),
        ...guide("Show me how", [
          d.platform === "win32" ? restart : `Open a terminal and run: ${restart}`,
          "Give it a few seconds, then check again.",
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
        ...guide("Show me how", ["Update T3 Code from its own app or with its installer.", "Then check again."]),
      },
    ];
  return [
    {
      ...base,
      state: "ok",
      message: version ? `T3 Code ${version} is connected.` : "T3 Code is connected.",
      detail: version ? `T3 Code ${version}` : undefined,
    },
  ];
}

/** The command each provider's driver is run by. Only what Kinbot can sign in or install itself is known. */
const commandOf = (driver: string): string | null => CLI_SPECS[driver]?.bin ?? null;

const folderName = (dir: string, home: string) => (dir.startsWith(`${home}/`) ? `~${dir.slice(home.length)}` : dir);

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
        message: `${provider.name}'s command is in ${folder}, but ${PRODUCT_NAME}'s background service can't see that folder.`,
        detail: `${search.file}\nBots can change that folder, so ${PRODUCT_NAME} won't run from it while bots are isolated. Install ${command} in a system folder instead.`,
      };
    const message = `${provider.name}'s command (${command}) is in ${folder}, but ${PRODUCT_NAME}'s background service can't see that folder.`;
    const detail = `${search.file}\nThe service looks in: ${d.servicePath()}`;
    // Windows' service starts from a script the installer writes: the way to change its PATH is to write it again.
    if (d.platform === "win32")
      return {
        ...base,
        state: "problem",
        message,
        detail,
        ...guide("Show me how", [
          `Open a terminal where \`${command}\` works.`,
          "Run: kinbot service install",
          `${PRODUCT_NAME} then starts with that terminal's folders.`,
        ]),
      };
    return {
      ...base,
      state: "problem",
      message,
      detail,
      action: {
        id: "fix-path",
        label: "Add the folder",
        param: search.dir,
        confirm: `${PRODUCT_NAME} will add ${folder} to the end of its background service's PATH and restart for a few seconds. If that doesn't work, the service is put back as it was. Your bots keep their work.`,
      },
    };
  }
  if (!provider.installed) {
    const can = provider.canInstall || (provider.task === null && CLI_SPECS[provider.driver]?.install);
    return {
      ...base,
      state: "problem",
      message: `${provider.name} isn't installed on this computer, so bots can't use it.`,
      detail: provider.message ?? undefined,
      ...(can
        ? { action: { id: "install", label: "Install", param: provider.id } satisfies HealthAction }
        : guide("Show me how", [`Install ${provider.name} the way its own page says, then check again.`])),
    };
  }
  if (!provider.signedIn && provider.auth !== "unknown")
    return {
      ...base,
      state: "problem",
      message: `${provider.name} is installed but not signed in, so bots can't use it yet.`,
      detail: provider.message ?? undefined,
      action: { id: "sign-in", label: "Sign in", param: provider.id },
    };
  if (provider.status === "error" || provider.status === "warning")
    return {
      ...base,
      state: "warn",
      message: provider.message
        ? provider.message.replace(/\s+/g, " ").trim()
        : `${provider.name} says something is off.`,
      detail: `T3 says: ${provider.status}`,
      action: { id: "open-providers", label: "Open providers" },
    };
  const who = provider.account?.email ?? provider.account?.label;
  return {
    ...base,
    state: "ok",
    message: who ? `${provider.name} is ready, signed in as ${who}.` : `${provider.name} is ready.`,
    detail: provider.version ? `Version ${provider.version}` : undefined,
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
        title: "AI providers",
        state: "problem",
        message: all.length
          ? "Every AI provider is turned off, so bots have nothing to run on."
          : "No AI provider was found, so bots have nothing to run on.",
        action: { id: "open-providers", label: "Open providers" },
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
  const base = { id: "push", group: "reach", title: "Notifications" } as const;
  try {
    const { devices } = await d.push();
    if (!devices)
      return [
        {
          ...base,
          // Nothing reaches you outside the app: a ✓ here would contradict the sentence and the "Set up" beside it.
          state: "warn",
          message: "No phone or computer gets notifications yet, so you only hear from your bots in the app.",
          action: { id: "open-notifications", label: "Set up" },
        },
      ];
    return [
      {
        ...base,
        state: "ok",
        message: `${devices === 1 ? "One device gets" : `${devices} devices get`} notifications from your bots.`,
      },
    ];
  } catch (error) {
    return [
      {
        ...base,
        state: "problem",
        message: "Notifications can't start, so a bot that needs you can't tap your shoulder.",
        detail: why(error),
        action: { id: "open-notifications", label: "Open notifications" },
      },
    ];
  }
}

export async function remoteChecks(d: SourceDeps): Promise<HealthCheck[]> {
  const base = { id: "remote", group: "reach", title: "Using it away from this computer" } as const;
  const access = await d.access();
  const tunnel = access.tunnel;
  const tailscale = access.tailscale;
  const open: HealthAction = { id: "open-remote", label: "Open access settings" };
  if (tunnel?.enabled && (!tunnel.url || tunnel.error))
    return [
      {
        ...base,
        state: "problem",
        message: "The Cloudflare link is on, but it isn't working, so your phone can't reach Kinbot that way.",
        detail: tunnel.error ?? undefined,
        action: open,
      },
    ];
  if (tailscale?.enabled && tailscale.serving === false)
    return [
      {
        ...base,
        state: "warn",
        message: "Tailscale is on, but Kinbot isn't being shared on your tailnet right now.",
        detail: tailscale.error,
        action: open,
      },
    ];
  if (tunnel?.enabled || tailscale?.enabled)
    return [
      {
        ...base,
        state: "ok",
        message: `You can open ${PRODUCT_NAME} from your phone through ${tunnel?.enabled ? "a Cloudflare link" : "Tailscale"}.`,
        detail: tunnel?.url ?? tailscale?.url ?? undefined,
      },
    ];
  return [
    {
      ...base,
      // Off is a fine choice, and the default: a muted mark, never counted as something to look at.
      state: "optional",
      message: `Only this computer can open ${PRODUCT_NAME}.`,
      action: { id: "open-remote", label: "Set up" },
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
  return [
    {
      id: "localhost",
      group: "reach",
      title: "localhost",
      state: "problem",
      message: localhostTakenMessage(at.port, at.host, at.profile),
      ...guide("Show me how", [
        "Open a terminal.",
        d.platform === "win32"
          ? `Run: netstat -ano | findstr :${at.port}`
          : `Run: lsof -nP -i :${at.port} -sTCP:LISTEN`,
        `Close the program listed there that isn't ${PRODUCT_NAME}, or tell the bot that started it to stop.`,
        "Give it half a minute, then check again.",
      ]),
    },
  ];
}

export async function addressChecks(d: SourceDeps): Promise<HealthCheck[]> {
  if (!d.address) return [];
  const base = { id: "address", group: "reach", title: `${PRODUCT_NAME}'s address` } as const;
  const a = await d.address();
  if (!a.configured)
    return [
      {
        ...base,
        state: "optional",
        message: `${PRODUCT_NAME} opens at ${a.fallback}. It can have a name instead of a number: https://kinbot.localhost.`,
        action: { id: "guide", label: "How to set it up" },
        guide: [
          "Open a terminal.",
          "Type: kinbot address setup",
          "Your computer's password is asked once, to add a certificate and start a small program that makes the name work.",
          `If anything goes wrong, ${PRODUCT_NAME} keeps opening at ${a.fallback}.`,
        ],
      },
    ];
  if (a.ready)
    return [
      {
        ...base,
        state: "ok",
        message: `${PRODUCT_NAME} opens at ${a.url}. The old address, ${a.fallback}, works too.`,
        detail: a.routes.join(", ") || undefined,
      },
    ];
  const cause =
    a.proxy !== "running"
      ? "the program that makes names work isn't running"
      : a.trusted === false
        ? "this computer doesn't trust its certificate"
        : a.route === "elsewhere"
          ? "the name goes to another program now"
          : a.route === "missing"
            ? `the name isn't registered for ${PRODUCT_NAME}`
            : "it couldn't be checked";
  return [
    {
      ...base,
      state: "warn",
      message: `The address ${a.url ?? "https://kinbot.localhost"} isn't working: ${cause}. ${PRODUCT_NAME} still opens at ${a.fallback}.`,
      detail: `proxy: ${a.proxy}, certificate: ${a.trusted === null ? "unknown" : a.trusted ? "trusted" : "not trusted"}, name: ${a.route}`,
      action: { id: "guide", label: "How to fix it" },
      guide: ["Open a terminal.", "Type: kinbot doctor", "To set the name up again: kinbot address setup"],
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
  "router.json": "health.keys.what.router",
  "voice-service.json": "health.keys.what.voice",
  "vault-key": "health.keys.what.vault",
  "secrets.env": "health.keys.what.secrets",
};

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
    message: late
      ? `${base.title} didn't answer in time. Check again in a moment.`
      : `${base.title} couldn't be checked right now.`,
    detail: why(error),
    action: { id: "recheck", label: "Check again" },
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
