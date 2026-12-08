// fork: Kinbot's own name on this computer, https://kinbot.localhost, served by a portless proxy (issue #88, part 2).
//
// The gateway keeps its own port and its own service (http://127.0.0.1:3780 never stops working). The name is a second way in: a
// portless proxy on 443 passes `kinbot.localhost` to that port, and the gateway accepts the name (PORTLESS_URL, see
// server/fork-local-names.mts). This file sets that up once, undoes it if anything fails, and tells the truth about it afterwards:
//   - A portless proxy that already runs (another project's) is reused as it is. Kinbot adds one route to it and never starts a
//     second proxy, never stops, restarts or cleans one, and never touches a route it did not add.
//   - Without one, the proxy runs as a background service of the person after ONE administrator prompt (sudo). What that prompt
//     pays for is a fixed list of root commands (fork-portless-ca.mts): the CA's trust, and on Linux the system setting that lets a
//     user program take port 443. Root never runs a file the person's programs can change: portless's own `trust` and `service
//     install` are not used (they re-run portless's script under sudo), and `assertElevatedArgv` refuses any root command that names
//     a path outside the system's folders.
//   - portless runs under Bun here, not Node 24: `--version`, `list`, `get`, `doctor`, `alias` and `proxy start` were all tried
//     without a `node` on PATH (docs/install.md, "The address").
//   - Every step that changed something is undone, in reverse, when a later one fails; the old address, http://127.0.0.1:3780,
//     then stays as it was, with plain words about what happened.
//   - What Kinbot changed is written down in `address.json`, in the keys' folder bots can't reach (fork-app-keys.mts), so
//     `kinbot address remove` and `kinbot uninstall` can undo exactly that. The address itself is never read from it: it is built
//     from the fixed name and the proxy's port.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import net from "node:net";
import path from "node:path";
import { PRODUCT_NAME } from "../shared/brand.mts";
import { appKeysDir } from "./fork-app-keys.mts";
import {
  addNss,
  assertOwnDir,
  createConstrainedCa,
  installLinuxTrust,
  installMacTrust,
  linuxTrustStore,
  readVerifiedCa,
  removeLinuxTrust,
  removeMacTrust,
  removeNss,
  SAFE_ENV,
  systemTool,
  type Elevate,
} from "./fork-portless-ca.mts";
import { copyBun, PORTLESS_VERSION } from "./fork-portless-copy.mts";
import type { run } from "./release.mts";

export { PORTLESS_VERSION };
type Exec = typeof run;

/** The route Kinbot's own gateway gets: `kinbot` + the proxy's `.localhost` is https://kinbot.localhost. */
export const ADDRESS_NAME = "kinbot";
export const PROXY_PORT = 443;
export const SYSCTL_FILE = "/etc/sysctl.d/99-kinbot-portless.conf";
export const SYSCTL_KEY = "net.ipv4.ip_unprivileged_port_start";
/** The values the port setting can have had before Kinbot lowered it (the kernel's default is 1024): anything else is never written back as root. */
export const SYSCTL_MIN = PROXY_PORT;
export const SYSCTL_MAX = 1024;
export const sysctlValueOk = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= SYSCTL_MIN && (value as number) <= SYSCTL_MAX;
export const MAC_AGENT_LABEL = "tools.kinbot.portless";
export const PROXY_UNIT = "kinbot-portless.service";

export type Route = { hostname: string; url: string; port: number; pid: number };
export type Inspection = {
  /** Whether the portless program could be run at all. */
  available: boolean;
  proxy: "running" | "stopped" | "unknown";
  /** The port the running proxy answers on. */
  proxyPort: number | null;
  https: boolean | null;
  /** Whether the system trusts the proxy's CA. null when it can't be told. */
  trusted: boolean | null;
  routes: Route[];
  findings: string[];
};

// ---------- names and addresses ----------

/** A profile id that can be a label of a name. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
/** A route's name for a profile: `work.kinbot` is https://work.kinbot.localhost. null for an id that isn't a plain label. */
export function profileRouteName(id: string): string | null {
  return LABEL.test(id) && id !== ADDRESS_NAME ? `${id}.${ADDRESS_NAME}` : null;
}
/** Whether `name` is one Kinbot may ever add or remove: `kinbot`, or `<label>.kinbot`. Nothing else, whatever a file says. */
export function ownRouteName(name: unknown): name is string {
  if (typeof name !== "string") return false;
  if (name === ADDRESS_NAME) return true;
  return name.endsWith(`.${ADDRESS_NAME}`) && profileRouteName(name.slice(0, -(ADDRESS_NAME.length + 1))) === name;
}
export const hostnameOf = (name: string, tld = "localhost") => `${name}.${tld}`;
/** `https://kinbot.localhost`, with the proxy's port only when it isn't the scheme's own. The host is always built here, never read. */
export function addressUrl(
  name: string,
  { https = true, port = PROXY_PORT }: { https?: boolean; port?: number | null } = {},
) {
  const own = https ? 443 : 80;
  return `${https ? "https" : "http"}://${hostnameOf(name)}${port && port !== own ? `:${port}` : ""}`;
}
export const fallbackUrl = (port: number) => `http://127.0.0.1:${port}`;

/** An address from outside (PORTLESS_URL) only when it is Kinbot's own name or a profile's, with nothing else in it. */
export function safeAddress(value: unknown): string | null {
  try {
    const url = new URL(String(value));
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      return null;
    if (url.pathname !== "/") return null;
    const host = url.hostname;
    if (!host.endsWith(".localhost")) return null;
    const name = host.slice(0, -".localhost".length);
    return ownRouteName(name) ? url.origin : null;
  } catch {
    return null;
  }
}

// ---------- what Kinbot wrote down ----------

/** What a setup changed on the computer, so that exactly that can be undone later. */
export type Changes = {
  /** The system setting that lets a user program take port 443, and what it was. */
  sysctl?: { file: string; previous: number };
  /** The CA added to the system's trusted ones (a Linux anchor file, or the macOS login keychain), and the browser's own store. */
  trust?: { kind: "linux" | "mac"; file?: string; fingerprint: string; nss: boolean };
  /** The proxy's background service. */
  unit?: { file: string; kind: "systemd" | "launchd" };
  /** The CA Kinbot made itself (name-constrained), in the proxy's state folder, and its fingerprint taken right after: the only one it ever trusts. */
  ca?: { created: true; fingerprint: string };
  /** The copies of Bun and of portless the proxy's service runs, in `~/.local/share/kinbot`. */
  copy?: true;
};

export type AddressRecord = {
  proxy: "reused" | "installed";
  /** The proxy's port and whether it serves HTTPS: with the fixed name, all that the address is made of. */
  proxyPort: number;
  https: boolean;
  routes: { name: string; port: number }[];
  changes: Changes;
  at: string;
};

/** Where the record is: in the keys' folder of this install, which bots can neither read nor change (fork-app-keys.mts). */
export const recordFile = (kinbotHome: string, userHome = homedir()) =>
  path.join(appKeysDir(userHome, kinbotHome), "address.json");

const int = (value: unknown, min: number, max: number): number | null =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max ? (value as number) : null;

/** The record, with everything checked: a field that isn't what it should be is dropped, so a changed file can't name another thing. */
export function readRecord(kinbotHome: string, userHome = homedir()): AddressRecord | null {
  try {
    const raw = JSON.parse(readFileSync(recordFile(kinbotHome, userHome), "utf8"));
    const proxyPort = int(raw?.proxyPort, 1, 65535);
    if (!raw || proxyPort === null || typeof raw.https !== "boolean" || !Array.isArray(raw.routes)) return null;
    const changes: Changes = {};
    const c = raw.changes ?? {};
    const previous = int(c.sysctl?.previous, SYSCTL_MIN, SYSCTL_MAX);
    if (c.sysctl?.file === SYSCTL_FILE && previous !== null) changes.sysctl = { file: SYSCTL_FILE, previous };
    if ((c.trust?.kind === "linux" || c.trust?.kind === "mac") && typeof c.trust.fingerprint === "string")
      changes.trust = {
        kind: c.trust.kind,
        ...(typeof c.trust.file === "string" ? { file: c.trust.file } : {}),
        fingerprint: c.trust.fingerprint,
        nss: c.trust.nss === true,
      };
    if ((c.unit?.kind === "systemd" || c.unit?.kind === "launchd") && typeof c.unit.file === "string")
      changes.unit = { kind: c.unit.kind, file: c.unit.file };
    if (c.ca?.created === true && typeof c.ca.fingerprint === "string")
      changes.ca = { created: true, fingerprint: c.ca.fingerprint };
    if (c.copy === true) changes.copy = true;
    return {
      proxy: raw.proxy === "installed" ? "installed" : "reused",
      proxyPort,
      https: raw.https,
      routes: raw.routes
        .filter((r: any) => r && ownRouteName(r.name) && int(r.port, 1, 65535) !== null)
        .map((r: any) => ({ name: r.name as string, port: r.port as number })),
      changes,
      at: String(raw.at ?? ""),
    };
  } catch {
    return null;
  }
}
export function writeRecord(kinbotHome: string, record: AddressRecord, userHome = homedir()) {
  const file = recordFile(kinbotHome, userHome);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}
export const clearRecord = (kinbotHome: string, userHome = homedir()) =>
  rmSync(recordFile(kinbotHome, userHome), { force: true });

/** The address of a route in the record: built from the fixed name and the proxy's own port. */
export const recordUrl = (record: Pick<AddressRecord, "https" | "proxyPort">, name = ADDRESS_NAME) =>
  addressUrl(name, { https: record.https, port: record.proxyPort });

// ---------- running portless ----------

/** The portless package inside this Kinbot: a release installs it with the server's dependencies, a checkout has it at the root. */
export function bundledPortless(serverDir: string): string {
  const own = path.join(serverDir, "node_modules", "portless");
  return existsSync(path.join(own, "dist", "cli.js")) ? own : path.join(serverDir, "..", "node_modules", "portless");
}

/**
 * The place Kinbot's copies of portless and Bun go, outside Kinbot's runtime folder: always `~/.local/share/kinbot`, the literal path
 * isolation's plan makes read-only for bots (never XDG_DATA_HOME, which a bot's environment or a service's may not share).
 */
export const dataDirOf = (home = homedir()) => path.join(home, ".local", "share", "kinbot");
/** portless's own state folder (`~/.portless`, or PORTLESS_STATE_DIR): its CA and key, its routes. */
export const stateDirOf = (env: NodeJS.ProcessEnv = process.env, home = homedir()) =>
  env.PORTLESS_STATE_DIR?.trim() || path.join(home, ".portless");

/**
 * The environment portless gets: only what it needs, with a PATH of system folders (portless starts `openssl`, and may start `sudo`).
 * PORTLESS_URL is the gateway's name for itself, nothing portless should read.
 */
export function portlessEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {
    ...SAFE_ENV,
    PATH: process.platform === "darwin" ? `${SAFE_ENV.PATH}:/opt/homebrew/bin:/usr/local/bin` : SAFE_ENV.PATH,
  };
  for (const key of ["HOME", "USER", "LOGNAME", "TMPDIR", "PORTLESS_STATE_DIR", "XDG_RUNTIME_DIR"])
    if (env[key] !== undefined) out[key] = env[key]!;
  return out;
}

/**
 * What Bun is told every time Kinbot runs it for portless: no `.env`, and no `bunfig.toml` (`--config=/dev/null`). Bun reads
 * `bunfig.toml` from the folder it runs in, and its `preload` runs code before the program: a file a bot wrote in `$HOME`
 * would run outside the sandbox. The unit also runs from `/`, so a stray file can't be found two ways.
 */
export const BUN_FLAGS = ["--no-env-file", "--config=/dev/null"] as const;

export type PortlessDeps = {
  /** Bun (portless runs under it) and the portless script. */
  bun: string;
  entry: string;
  exec: Exec;
  env?: NodeJS.ProcessEnv;
};

const parse = (text: string): any => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
/** run() rejects with the output attached when the command exits non-zero; `doctor` exits 1 on a failed check and still prints. */
const outputOf = (error: unknown): string => String((error as { stdout?: string })?.stdout ?? "");

export function createPortless({ bun, entry, exec, env = process.env }: PortlessDeps) {
  const call = (args: string[], options: { timeout?: number } = {}) =>
    exec(bun, [...BUN_FLAGS, entry, ...args], { env: portlessEnv(env), cwd: "/", timeout: options.timeout ?? 20_000 });

  async function inspect(): Promise<Inspection> {
    const empty: Inspection = {
      available: false,
      proxy: "unknown",
      proxyPort: null,
      https: null,
      trusted: null,
      routes: [],
      findings: [],
    };
    let report: any = null;
    try {
      report = parse(await call(["doctor", "--json"]));
    } catch (error) {
      report = parse(outputOf(error));
    }
    if (!report || !Array.isArray(report.findings)) return empty;
    const messages: string[] = report.findings.map((f: any) => String(f?.message ?? ""));
    const responding = messages.map((m) => /^Proxy is responding on port (\d+)/.exec(m)).find(Boolean);
    const stopped = messages.some((m) => m.startsWith("Proxy is not running"));
    const trustLine = messages.find((m) => /Local CA/.test(m));
    let routes: Route[] = [];
    try {
      const listed = parse(await call(["list", "--json"]));
      if (Array.isArray(listed?.routes)) {
        routes = listed.routes
          .filter((r: any) => r && typeof r.hostname === "string" && Number.isInteger(r.port))
          .map((r: any) => ({ hostname: r.hostname, url: String(r.url ?? ""), port: r.port, pid: Number(r.pid ?? 0) }));
      }
    } catch {
      /* the routes stay empty: the doctor's answer is still true */
    }
    return {
      available: true,
      proxy: responding ? "running" : stopped ? "stopped" : "unknown",
      proxyPort: responding ? Number(responding[1]) : null,
      https: typeof report.mode === "string" ? report.mode.startsWith("HTTPS") : null,
      trusted: !trustLine ? null : /is trusted/.test(trustLine) ? true : /not trusted/.test(trustLine) ? false : null,
      routes,
      findings: messages,
    };
  }

  return {
    inspect,
    /** Adds (or, for a name that is already an alias, replaces) a persistent route. Never --force: a running app's route stays. */
    alias: (name: string, port: number) => call(["alias", name, String(port)]),
    /** Removes a static route only: a route a running app owns is left (portless's own rule). */
    unalias: (name: string) => call(["alias", "--remove", name]),
  };
}
export type Portless = ReturnType<typeof createPortless>;

// ---------- the proxy as the person's own service ----------

const unitQuote = (value: string) =>
  /[\s"\\]/.test(value) ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : value;
const xml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The proxy's command line: in the foreground (the service manager keeps it), HTTPS, the CA's trust done by Kinbot's own fixed steps. */
export function proxyArgs(
  entry: string,
  { port = PROXY_PORT, unprivileged = false }: { port?: number; unprivileged?: boolean } = {},
) {
  return [
    entry,
    "proxy",
    "start",
    "--foreground",
    "--https",
    ...(unprivileged ? ["--unprivileged"] : []),
    "-p",
    String(port),
    "--skip-trust",
  ];
}

/**
 * A systemd user unit for the proxy. It runs as the person (`systemctl --user`) with their own state folder (`~/.portless`, where
 * the CA is), so it needs no root to start and gives root nothing to run. What it runs is protected two ways:
 *   - `bun` is Kinbot's own COPY of Bun (`~/.local/share/kinbot/bun/bun`, read-only for bots), and the first `ExecStartPre` is the
 *     system's `sha256sum --check` on its manifest: a Bun that isn't those bytes never starts. The manifest is beside the copy, so this is
 *     as strong as that folder's protection (read-only for bots), no stronger; the point is that the system's program checks, not a Bun;
 *   - the second `ExecStartPre` is `kinbot address verify-copy`, which checks the copy of portless against the pinned digest and puts
 *     it back from the release when it differs (a start that can't is refused).
 * It runs from `/` and with `--config=/dev/null`: Bun reads `bunfig.toml` from where it runs, and a `preload` in one is code.
 */
export function proxyUnit({
  bun,
  sha256sum,
  manifest,
  entry,
  home,
  cli,
  kinbotHome,
  port = PROXY_PORT,
}: {
  bun: string;
  sha256sum: string;
  manifest: string;
  entry: string;
  home: string;
  cli: string;
  kinbotHome: string;
  port?: number;
}) {
  return `[Unit]
Description=Portless HTTPS proxy for Kinbot's name (kinbot.localhost)
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=/
Environment=${unitQuote(`HOME=${home}`)}
Environment=${unitQuote(`PORTLESS_STATE_DIR=${path.join(home, ".portless")}`)}
Environment=${unitQuote(`THREEBOT_HOME=${kinbotHome}`)}
Environment=PORTLESS_SYNC_HOSTS=0
ExecStartPre=${[sha256sum, "--check", "--quiet", manifest].map(unitQuote).join(" ")}
ExecStartPre=${[bun, ...BUN_FLAGS, cli, "address", "verify-copy"].map(unitQuote).join(" ")}
ExecStart=${[bun, ...BUN_FLAGS, ...proxyArgs(entry, { port })].map(unitQuote).join(" ")}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
`;
}
export const proxyUnitFile = (home: string) => path.join(home, ".config", "systemd", "user", PROXY_UNIT);

/**
 * A launchd agent for the proxy on a Mac. macOS lets a program that isn't root take 443 on the wildcard address, which is what
 * `--unprivileged` binds (and only people on this computer may talk to it), so the agent needs no root either. It runs Kinbot's copy
 * of Bun, from `/` and with `--config=/dev/null`, like the Linux unit; launchd has no start-up check, so `kinbot doctor` checks the copies.
 */
export function proxyPlist({
  bun,
  entry,
  home,
  port = PROXY_PORT,
}: {
  bun: string;
  entry: string;
  home: string;
  port?: number;
}) {
  const log = path.join(home, ".portless", "kinbot-proxy.log");
  const env = {
    HOME: home,
    PORTLESS_STATE_DIR: path.join(home, ".portless"),
    PORTLESS_SYNC_HOSTS: "0",
    PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
  <dict>
    <key>Label</key><string>${MAC_AGENT_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${[bun, ...BUN_FLAGS, ...proxyArgs(entry, { port, unprivileged: true })].map((arg) => `      <string>${xml(arg)}</string>`).join("\n")}
    </array>
    <key>WorkingDirectory</key><string>/</string>
    <key>EnvironmentVariables</key>
    <dict>
${Object.entries(env)
  .map(([k, v]) => `      <key>${xml(k)}</key><string>${xml(v)}</string>`)
  .join("\n")}
    </dict>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>5</integer>
    <key>StandardOutPath</key><string>${xml(log)}</string>
    <key>StandardErrorPath</key><string>${xml(log)}</string>
  </dict>
</plist>
`;
}
export const macAgentFile = (home: string) => path.join(home, "Library", "LaunchAgents", `${MAC_AGENT_LABEL}.plist`);

// ---------- setting it up ----------

/** Whether something already listens on `port` of the loopback: a proxy of another kind, or any program. */
export const portBusy = (port: number, host = "127.0.0.1", timeoutMs = 800): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (busy: boolean) => {
      socket.destroy();
      resolve(busy);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

export type SetupDeps = {
  platform: NodeJS.Platform;
  /** The person's home (where `.portless`, `.config` and `Library` are). */
  home: string;
  kinbotHome: string;
  /** The gateway's port: what the route points at. */
  port: number;
  portless: Portless;
  /** The Bun that runs this CLI: copied (once, checked) into `dataDir`, and the copy is what the proxy's service runs. */
  bunSource: string;
  /** `~/.local/share/kinbot`: where the copies of Bun and portless live. */
  dataDir: string;
  /** The verified copy of portless's entry script (fork-portless-copy.mts). */
  entry: string;
  /** Kinbot's own CLI, which the proxy's unit runs before each start to check the copy. */
  cli: string;
  /** portless's state folder: where its CA is. */
  stateDir: string;
  /** Runs a command as the person. */
  exec: Exec;
  /** The one place root commands go (fork-portless-ca.mts). */
  elevate: Elevate;
  /** Reads `net.ipv4.ip_unprivileged_port_start` (Linux). */
  portStart?: () => number | null;
  /** Something answers on this port of the loopback (a seam for a test). */
  busy?: (port: number) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  /** The system's own program called `name`, never one found on PATH. */
  tool?: (name: string) => string | null;
  /** How many seconds to wait for the proxy after starting it. */
  waitSeconds?: number;
  /** The CA of the proxy's state folder, made (name-constrained) when none is there: its fingerprint, or null when one was there. */
  makeCa?: (stateDir: string) => { fingerprint: string; pem: string } | null;
  readCa?: typeof readVerifiedCa;
  /** Copies Bun into `dataDir` (a seam for a test). */
  copyBun?: typeof copyBun;
  /** Where the system keeps trusted CAs (Linux). */
  trustStore?: () => ReturnType<typeof linuxTrustStore>;
  /** Registers what to do when the person presses Ctrl-C (or the process is told to stop); returns how to take it off. */
  onInterrupt?: (handler: () => void) => () => void;
  /** Ends the process after an interrupt, once what was done is undone. */
  exit?: (code: number) => void;
  /** Where the lines of an interrupted run go. */
  log?: (line: string) => void;
  /** How long a run told to stop gets to unwind by itself before it is undone anyway (a test shortens it). */
  graceMs?: number;
  /** The clock (a test). */
  now?: () => Date;
};

export type Reason =
  | "disabled"
  | "unsupported"
  | "no-bun"
  | "password-refused"
  | "port-busy"
  | "name-taken"
  | "state-folder"
  | "ca-not-ours"
  | "ca-untrusted"
  | "trust-failed"
  | "proxy-failed"
  | "route-failed";
export type SetupResult =
  | { ok: true; url: string; proxy: "reused" | "installed"; lines: string[] }
  | { ok: false; reason: Reason; lines: string[] };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function readPortStart(): number | null {
  try {
    const value = parseInt(readFileSync("/proc/sys/net/ipv4/ip_unprivileged_port_start", "utf8").trim(), 10);
    return Number.isNaN(value) ? null : value;
  } catch {
    return null;
  }
}

/** The line a person sees before the administrator prompt: what is about to change on the computer, and why. */
export function whatWillChange(
  platform: NodeJS.Platform,
  { needsProxy, needsTrust, needsPorts }: { needsProxy: boolean; needsTrust: boolean; needsPorts: boolean },
): string[] {
  if (!needsProxy && !needsTrust) return [];
  const lines = [
    `To open ${PRODUCT_NAME} at https://${hostnameOf(ADDRESS_NAME)} instead of a number, your computer's administrator password is asked once:`,
  ];
  if (needsTrust && platform === "darwin")
    lines.push(
      "  - a certificate is added to your own keychain, so the browser shows a lock (macOS asks for it in a window);",
    );
  else if (needsTrust)
    lines.push(
      "  - a certificate is added to the trusted ones, so the browser shows a lock and no warning (it may only sign names ending in .localhost);",
    );
  if (needsPorts && platform === "linux")
    lines.push(
      `  - programs of yours are allowed to use port 443, the one web addresses use (a setting in ${SYSCTL_FILE}, taken out again when you remove the address);`,
    );
  if (needsProxy)
    lines.push(
      "  - a small program starts with your computer, as you, and sends that address to " + PRODUCT_NAME + ".",
    );
  lines.push(`${PRODUCT_NAME} keeps working at its old address in any case.`);
  return lines;
}

/** One thing a run changed and how to put it back. `key` says which part of the record it clears once it worked. */
type Undo = { label: string; key?: keyof Changes; run: () => Promise<void> };

/**
 * What a run is doing, written down as it goes. Before each change the record says what is about to change, so a run that is
 * interrupted (Ctrl-C, a crash, an undo that fails) still leaves what `kinbot address remove` needs to put it back. When the run
 * ends, the record is the finished setup, or (after a rollback) only what could not be undone, or nothing.
 */
function createJournal(d: SetupDeps, previous: AddressRecord | null, check: () => void = () => {}) {
  const undo: Undo[] = [];
  const changes: Changes = { ...previous?.changes };
  const kind = {
    proxy: previous?.proxy ?? ("reused" as "reused" | "installed"),
    proxyPort: previous?.proxyPort ?? PROXY_PORT,
    https: previous?.https ?? true,
  };
  const write = (routes: AddressRecord["routes"]) =>
    writeRecord(
      d.kinbotHome,
      { ...kind, routes, changes: { ...changes }, at: (d.now?.() ?? new Date()).toISOString() },
      d.home,
    );
  return {
    undo,
    changes,
    kind,
    /** Writes what is about to change, before it does. The routes are the ones that were there before. */
    note: () => (check(), write(previous?.routes ?? [])),
    finish: (routes: AddressRecord["routes"]) => (check(), write(routes)),
    /** What the run has changed so far, to be written back after a rollback that raced a step still running. */
    snapshot: (): Changes => ({ ...changes }),
    keep: (snapshot: Changes) => {
      Object.assign(changes, snapshot);
      write(previous?.routes ?? []);
    },
    /** Undoes everything, last first; a step that worked clears its part of the record, one that failed leaves it. Returns what to say. */
    async rollback(): Promise<string[]> {
      const lines: string[] = [];
      for (const step of undo.toReversed()) {
        try {
          await step.run();
          lines.push(`Undone: ${step.label}.`);
          if (step.key) delete changes[step.key];
        } catch (error) {
          lines.push(`Couldn't undo ${step.label} (${message(error)}); \`kinbot address remove\` will try again.`);
        }
      }
      undo.length = 0;
      try {
        // What could not be undone stays in the record, for `kinbot address remove`; with nothing left the record is what it was before.
        if (previous) write(previous.routes);
        else if (Object.keys(changes).length) write([]);
        else clearRecord(d.kinbotHome, d.home);
      } catch {
        /* the record may not be writable: what was said above is all there is */
      }
      return lines;
    },
  };
}

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
// `on`, not `once`: a second Ctrl-C while the undo runs must be swallowed, not kill the process with the undo half done (the handler
// ignores repeats).
const onSignals = (handler: () => void) => {
  for (const signal of SIGNALS) process.on(signal, handler);
  return () => {
    for (const signal of SIGNALS) process.off(signal, handler);
  };
};

/** How long a run that was told to stop gets to unwind by itself before it is undone anyway (a step that hangs). */
const INTERRUPT_GRACE_MS = 20_000;

/** The deps a run's FORWARD steps use. After an interrupt each refuses to start (it throws), so no step starts after the signal. */
type Guarded = SetupDeps & { raw: SetupDeps; check: () => void };
/** The deps an undo step uses: the real ones, never the guarded ones (an undo must run after the interrupt). */
const rawOf = (d: SetupDeps): SetupDeps => (d as Partial<Guarded>).raw ?? d;

function guard(d: SetupDeps, ctl: { aborted: boolean }): Guarded {
  const check = () => {
    if (ctl.aborted) throw new Error("interrupted");
  };
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  return {
    ...d,
    raw: d,
    check,
    exec: ((...args: Parameters<Exec>) => (check(), d.exec(...args))) as Exec,
    elevate: {
      ask: async () => (check(), d.elevate.ask()),
      run: async (argv, input) => (check(), d.elevate.run(argv, input)),
      drop: () => d.elevate.drop(),
    },
    portless: {
      inspect: async () => (check(), d.portless.inspect()),
      alias: async (name, port) => (check(), d.portless.alias(name, port)),
      unalias: async (name) => (check(), d.portless.unalias(name)),
    },
    sleep: async (ms) => {
      check();
      await sleep(ms);
      check();
    },
    makeCa: (dir) => (check(), (d.makeCa ?? createConstrainedCa)(dir)),
    copyBun: (...args) => (check(), (d.copyBun ?? copyBun)(...args)),
  };
}

/**
 * Sets the name up once. Order matters: the proxy first (reused when one runs), then the trust, then the route. Every refusal
 * comes back as a reason and plain lines, never a thrown error, and everything this run changed is undone first (the `sudo`
 * session is ended afterwards, `sudo -k`, whatever happened).
 *
 * Ctrl-C (SIGINT), SIGTERM and SIGHUP stop the run: from the signal on, every step that would start (a root command, a command of
 * the person's, the proxy's route, a write of the record, the wait for the proxy) refuses, the run unwinds, and only then is what was
 * done undone, once (`settle` is one promise), `sudo -k` run and the process ended with 130. A step that never returns is undone
 * after a grace period anyway.
 */
export async function setupAddress(d: SetupDeps): Promise<SetupResult> {
  const ctl = { aborted: false };
  const journal = createJournal(d, readRecord(d.kinbotHome, d.home), () => {
    if (ctl.aborted) throw new Error("interrupted");
  });
  const g = guard(d, ctl);
  let asked = false;
  let dropped = false;
  // `sudo -k` once, however the run ends.
  const drop = async () => {
    if (!asked || dropped) return;
    dropped = true;
    await d.elevate.drop().catch(() => {});
  };
  // The rollback runs once: a failure caused by the signal, and the signal's own timer, share this promise.
  let settling: Promise<string[]> | null = null;
  const settle = () =>
    (settling ??= (async () => {
      const lines = await journal.rollback();
      await drop();
      return lines;
    })());
  let stopping: Promise<SetupResult> | null = null;
  /**
   * Ends a stopped run: undo, `sudo -k`, say so, exit 130. `late` is the grace timer: a forward step is still pending, so it may
   * finish AFTER the undo (a `update-ca-trust` that hangs, then rebuilds the bundle with the certificate in it). What the run had
   * changed is then kept in the record, so `kinbot address remove` finishes the cleanup instead of believing nothing is left.
   */
  const stopped = (late = false): Promise<SetupResult> =>
    (stopping ??= (async () => {
      const snapshot = late ? journal.snapshot() : null;
      const lines = [...(await settle())];
      if (snapshot && Object.keys(snapshot).length) {
        try {
          journal.keep(snapshot);
          lines.push(
            "A step was still running when the run was stopped: what it was doing is kept in the record, and `kinbot address remove` will check it.",
          );
        } catch {
          /* the record may not be writable */
        }
      }
      lines.push(`Stopped. ${PRODUCT_NAME} still opens at ${fallbackUrl(d.port)}, as before.`);
      for (const line of lines) (d.log ?? console.error)(line);
      (d.exit ?? process.exit)(130);
      return { ok: false, reason: "proxy-failed", lines } as SetupResult;
    })());
  let grace: ReturnType<typeof setTimeout> | undefined;
  const off = (d.onInterrupt ?? onSignals)(() => {
    if (ctl.aborted) return; // a second signal while the run is being undone changes nothing
    ctl.aborted = true;
    grace = setTimeout(() => void stopped(true), d.graceMs ?? INTERRUPT_GRACE_MS);
    grace.unref?.();
  });
  try {
    const result = await runSetup(g, journal, () => (asked = true));
    if (ctl.aborted) return await stopped(); // even a run that finished: the person asked it to stop
    if (result.ok) {
      await drop();
      return result;
    }
    // What was undone goes before the last line, which says where Kinbot still is.
    const undone = await settle();
    return { ...result, lines: [...result.lines.slice(0, -1), ...undone, ...result.lines.slice(-1)] };
  } catch (error) {
    if (ctl.aborted) return await stopped();
    const lines = await settle();
    return {
      ok: false,
      reason: "proxy-failed",
      lines: [
        `Something went wrong (${message(error)}).`,
        ...lines,
        `${PRODUCT_NAME} still opens at ${fallbackUrl(d.port)}, as before.`,
      ],
    };
  } finally {
    clearTimeout(grace);
    off();
  }
}

async function runSetup(
  d: Guarded,
  journal: ReturnType<typeof createJournal>,
  askedPassword: () => void,
): Promise<SetupResult> {
  const { undo, changes } = journal;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const tool = d.tool ?? ((name: string) => systemTool(name));
  const busy = d.busy ?? portBusy;
  const readCa = d.readCa ?? readVerifiedCa;
  const lines: string[] = [];
  const say = (line: string) => lines.push(line);
  const old = fallbackUrl(d.port);
  const stay = (reason: Reason, ...why: string[]): SetupResult => ({
    ok: false,
    reason,
    lines: [...lines, ...why, `${PRODUCT_NAME} still opens at ${old}, as before.`],
  });
  if (d.platform !== "linux" && d.platform !== "darwin")
    return stay("unsupported", "A name instead of a port number isn't available on this system yet.");

  // portless's folder holds the CA and its key: a link, a folder of someone else's or one open to others is not one to trust.
  try {
    assertOwnDir(d.stateDir);
    assertOwnDir(d.dataDir);
  } catch (error) {
    return stay("state-folder", `${message(error)}, so the name can't be set up.`);
  }

  let state = await d.portless.inspect();
  if (!state.available) return stay("no-bun", "The program that makes the name couldn't run here.");
  const record = readRecord(d.kinbotHome, d.home);
  const name = ADDRESS_NAME;
  const hostname = hostnameOf(name);

  // The name must be free, or already ours (a second run of the installer).
  const existing = state.routes.find((r) => r.hostname === hostname);
  const ours = record?.routes.some((r) => r.name === name) === true;
  if (existing && existing.port !== d.port && !(ours && existing.pid === 0))
    return stay(
      "name-taken",
      `The name ${hostname} already goes to another program (port ${existing.port}), so ${PRODUCT_NAME} doesn't take it.`,
    );
  if (existing && existing.pid > 0)
    return stay(
      "name-taken",
      `The name ${hostname} is in use by a program that is running right now, so ${PRODUCT_NAME} doesn't take it.`,
    );

  const sudoAsk = async (): Promise<boolean> => {
    askedPassword();
    return d.elevate.ask();
  };
  const denied = () =>
    stay("password-refused", "The administrator password wasn't given (or this isn't a window where it can be asked).");

  let proxy: "reused" | "installed" = "reused";
  if (state.proxy === "running") {
    say(
      `A proxy for local names is already running on this computer${state.proxyPort ? ` (port ${state.proxyPort})` : ""}. ${PRODUCT_NAME} will use it and leave it as it is.`,
    );
    journal.kind.proxy = record?.proxy ?? "reused";
    journal.kind.proxyPort = state.proxyPort ?? PROXY_PORT;
    journal.kind.https = state.https !== false;
    if (state.https && state.trusted === false) {
      // Kinbot never makes a computer trust a certificate it didn't make: the only CA root ever hands to the trust store is one whose
      // fingerprint Kinbot recorded when it created it (the path below). A proxy that already runs has a CA of its own (portless makes
      // it with no name constraint), and a folder anybody could have planted a CA in. If the computer doesn't trust it yet, that is
      // for the person to do knowingly.
      return stay(
        "ca-untrusted",
        `A proxy for local names is running, but this computer doesn't trust its certificate yet, and ${PRODUCT_NAME} never makes a computer trust a certificate it didn't make itself. If you want that proxy's names, trust its certificate yourself (for portless: \`portless trust\`), then run \`kinbot address setup\` again; or stop that proxy and let ${PRODUCT_NAME} start its own.`,
      );
    }
  } else {
    // Never a second proxy: if something already holds the port, it is not ours to replace.
    if (await busy(PROXY_PORT))
      return stay(
        "port-busy",
        `Another program already uses port ${PROXY_PORT} on this computer, so the name can't be set up.`,
      );
    proxy = "installed";
    journal.kind.proxy = "installed";
    journal.kind.proxyPort = PROXY_PORT;
    journal.kind.https = true;
    const systemctl = tool("systemctl");
    if (d.platform === "linux" && !(systemctl && (await userBusOk(d, systemctl))))
      return stay("unsupported", "This computer has no per-user background services (systemd), which the name needs.");
    const current = (d.portStart ?? readPortStart)();
    const needsPorts = d.platform === "linux" && current !== null && current > PROXY_PORT;
    for (const line of whatWillChange(d.platform, { needsProxy: true, needsTrust: state.trusted !== true, needsPorts }))
      say(line);
    if (d.platform === "linux" && !(await sudoAsk())) return denied();

    // The CA first, so the proxy keeps the one made here (with its name constraint) and never makes an unconstrained one. Its
    // fingerprint is taken the moment it exists: that is the only CA this run will trust, however the files change after.
    let made: { fingerprint: string; pem: string } | null;
    try {
      made = (d.makeCa ?? createConstrainedCa)(d.stateDir);
    } catch (error) {
      return stay("proxy-failed", `The certificate couldn't be made (${message(error)}).`);
    }
    if (made) {
      changes.ca = { created: true, fingerprint: made.fingerprint };
      // The undo is registered first: the certificate exists now, and an interrupt at the next line must still take it away.
      undo.push({ label: "the certificate made for the proxy", key: "ca", run: async () => removeCaFiles(d.stateDir) });
      journal.note();
    } else if (state.trusted !== true) {
      // A certificate was already in portless's folder, Kinbot didn't make it, and the computer doesn't trust it: it could be anybody's.
      return stay(
        "ca-not-ours",
        `A certificate is already in ${d.stateDir} that ${PRODUCT_NAME} didn't make, and this computer doesn't trust it yet, so ${PRODUCT_NAME} won't trust it. If nothing else uses that folder, move it away and try again.`,
      );
    }
    if (d.platform === "linux" && needsPorts) {
      const failed = await setPortSetting(d, journal, current!, tool);
      if (failed) return stay("proxy-failed", failed);
    }
    const started = await startProxy(d, journal, tool, sleep);
    if (started) return stay("proxy-failed", started);
    state = await d.portless.inspect();
    if (state.proxy !== "running") return stay("proxy-failed", "The proxy was started, but it doesn't answer.");
    if (state.https !== false && state.trusted !== true) {
      if (!made)
        return stay(
          "ca-not-ours",
          "The certificate in portless's folder isn't one Kinbot made, so it won't be trusted.",
        );
      const failed = await trustCa(d, journal, readCa, made, say, tool);
      if (failed) return stay("trust-failed", failed);
      if ((await d.portless.inspect()).trusted !== true)
        return stay("trust-failed", "The certificate was added, but this computer still doesn't trust it.");
    }
  }

  const added = !existing;
  try {
    await d.portless.alias(name, d.port);
  } catch (error) {
    return stay("route-failed", `The name couldn't be registered (${message(error)}).`);
  }
  if (added)
    undo.push({
      label: `the name ${hostname}`,
      run: () =>
        rawOf(d)
          .portless.unalias(name)
          .then(() => {}),
    });
  const https = state.https !== false;
  const proxyPort = state.proxyPort ?? PROXY_PORT;
  journal.kind.proxy = record?.proxy === "installed" ? "installed" : proxy;
  journal.kind.proxyPort = proxyPort;
  journal.kind.https = https;
  const routes = [{ name, port: d.port }, ...(record?.routes.filter((r) => r.name !== name) ?? [])];
  try {
    journal.finish(routes);
  } catch (error) {
    return stay("route-failed", `What was set up couldn't be written down (${message(error)}).`);
  }
  const url = recordUrl({ https, proxyPort });
  say(`The name ${url} now goes to ${PRODUCT_NAME}.`);
  return { ok: true, url, proxy, lines };
}

/** The CA read from portless's folder, or why it can't be trusted. */
type CaRead = { ok: true; ca: ReturnType<typeof readVerifiedCa> } | { ok: false; reason: Reason; line: string };

/**
 * Whether the CA in portless's folder may be trusted, or why not: only the one Kinbot made, by the fingerprint it took when it made
 * it, so a swap in between fails. A name constraint is never enough on its own (a certificate can carry one and still be somebody's
 * to plant). The CA is read once, and the bytes that pass are the bytes that are used.
 */
function judgeCa(d: SetupDeps, readCa: typeof readVerifiedCa, expected: { fingerprint: string; pem: string }): CaRead {
  let ca: ReturnType<typeof readVerifiedCa>;
  try {
    ca = readCa(d.stateDir);
  } catch (error) {
    return { ok: false, reason: "trust-failed", line: `The proxy's certificate can't be trusted: ${message(error)}.` };
  }
  // The file in the folder must be byte for byte the certificate Kinbot made: anything else (a swap right after it was written)
  // is refused. And what root is handed is Kinbot's own bytes from memory, never what the folder holds.
  if (ca.pem !== expected.pem || ca.info.fingerprint !== expected.fingerprint)
    return {
      ok: false,
      reason: "ca-not-ours",
      line: "The certificate in portless's folder isn't the one Kinbot made a moment ago (it changed), so it won't be trusted.",
    };
  return { ok: true, ca: { pem: expected.pem, info: ca.info } };
}

/** Whether `systemctl --user` can talk to this person's service manager. */
async function userBusOk(d: SetupDeps, systemctl: string): Promise<boolean> {
  try {
    await d.exec(systemctl, ["--user", "show-environment"], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/** Takes out the CA files this run made, and what the proxy made from them: the next try starts clean. */
function removeCaFiles(stateDir: string) {
  for (const name of ["ca.pem", "ca-key.pem", "ca.srl", "server.pem", "server-key.pem"])
    rmSync(path.join(stateDir, name), { force: true });
  rmSync(path.join(stateDir, "host-certs"), { recursive: true, force: true });
}

/** Writes the one system setting, as root with fixed text, and records what it was first. Returns the failure, or null. */
async function setPortSetting(
  d: SetupDeps,
  journal: ReturnType<typeof createJournal>,
  previous: number,
  tool: (name: string) => string | null,
): Promise<string | null> {
  // Whatever the value was, it has to be one Kinbot can later write back as root: 443 to 1024 (the kernel's default is 1024).
  if (!sysctlValueOk(previous))
    return `This computer's setting for which ports programs of yours may use is unusual (${previous}), so ${PRODUCT_NAME} won't change it.`;
  const tee = tool("tee");
  const sysctl = tool("sysctl");
  const rm = tool("rm");
  if (!tee || !sysctl || !rm) return "A system program that sets port 443 free for you isn't where it should be.";
  const setting = `# Written by the Kinbot installer: lets programs of yours use port ${PROXY_PORT}, for https://kinbot.localhost.\n${SYSCTL_KEY}=${PROXY_PORT}\n`;
  // Written down BEFORE the root command: if the run stops halfway, the record still says what to put back.
  journal.changes.sysctl = { file: SYSCTL_FILE, previous };
  journal.note();
  journal.undo.push({
    label: "the setting for port 443",
    key: "sysctl",
    run: async () => {
      const r = rawOf(d);
      await r.elevate.run([rm, "-f", SYSCTL_FILE]);
      await r.elevate.run([sysctl, "-w", `${SYSCTL_KEY}=${previous}`]);
    },
  });
  try {
    await d.elevate.run([tee, SYSCTL_FILE], setting);
    await d.elevate.run([sysctl, "-w", `${SYSCTL_KEY}=${PROXY_PORT}`]);
  } catch (error) {
    return `The setting that lets programs of yours use port 443 couldn't be changed (${message(error)}).`;
  }
  const now = (d.portStart ?? readPortStart)();
  if (now !== null && now > PROXY_PORT) return "The setting that lets programs of yours use port 443 didn't take.";
  return null;
}

/** Starts the proxy as a service of the person and waits for it. Returns the failure, or null when it runs. */
async function startProxy(
  d: SetupDeps,
  journal: ReturnType<typeof createJournal>,
  tool: (name: string) => string | null,
  sleep: (ms: number) => Promise<void>,
): Promise<string | null> {
  const { undo, changes } = journal;
  mkdirSync(path.join(d.home, ".portless"), { recursive: true, mode: 0o700 });
  // Kinbot's own copy of Bun: what the service runs, in a folder bots only read (never the `bun` a bot may be able to write).
  let bun: { path: string; manifest: string };
  try {
    bun = (d.copyBun ?? copyBun)({ source: d.bunSource, dataDir: d.dataDir });
  } catch (error) {
    return `A copy of Bun for the proxy couldn't be made (${message(error)}).`;
  }
  changes.copy = true;
  undo.push({
    label: "the copies of Bun and portless for the proxy",
    key: "copy",
    run: async () => {
      rmSync(path.join(d.dataDir, "portless"), { recursive: true, force: true });
      rmSync(path.join(d.dataDir, "bun"), { recursive: true, force: true });
      rmSync(path.join(d.dataDir, "bun.sha256"), { force: true });
    },
  });
  if (d.platform === "darwin") {
    const file = macAgentFile(d.home);
    mkdirSync(path.dirname(file), { recursive: true });
    changes.unit = { kind: "launchd", file };
    journal.note();
    writeFileSync(file, proxyPlist({ bun: bun.path, entry: d.entry, home: d.home }));
    const { loadLaunchAgent, guiDomain } = await import("./fork-launchd.mts");
    undo.push({
      label: "the proxy's background service",
      key: "unit",
      run: async () => {
        await rawOf(d)
          .exec("launchctl", ["bootout", `${guiDomain()}/${MAC_AGENT_LABEL}`])
          .catch(() => {});
        rmSync(file, { force: true });
      },
    });
    try {
      await loadLaunchAgent({ domain: guiDomain(), label: MAC_AGENT_LABEL, file, exec: d.exec });
    } catch (error) {
      return `The proxy couldn't be started (${message(error)}).`;
    }
  } else {
    const systemctl = tool("systemctl");
    const sha256sum = tool("sha256sum");
    if (!systemctl || !sha256sum) return "systemctl or sha256sum isn't in a system folder.";
    const file = proxyUnitFile(d.home);
    mkdirSync(path.dirname(file), { recursive: true });
    changes.unit = { kind: "systemd", file };
    journal.note();
    writeFileSync(
      file,
      proxyUnit({
        bun: bun.path,
        sha256sum,
        manifest: bun.manifest,
        entry: d.entry,
        home: d.home,
        cli: d.cli,
        kinbotHome: d.kinbotHome,
      }),
    );
    undo.push({
      label: "the proxy's background service",
      key: "unit",
      run: async () => {
        const r = rawOf(d);
        await r.exec(systemctl, ["--user", "disable", "--now", PROXY_UNIT]).catch(() => {});
        await r.exec(systemctl, ["--user", "reset-failed", PROXY_UNIT]).catch(() => {});
        rmSync(file, { force: true });
        await r.exec(systemctl, ["--user", "daemon-reload"]).catch(() => {});
      },
    });
    try {
      await d.exec(systemctl, ["--user", "daemon-reload"]);
      await d.exec(systemctl, ["--user", "enable", "--now", PROXY_UNIT]);
    } catch (error) {
      return `The proxy couldn't be started (${message(error)}).`;
    }
  }
  for (let waited = 0; waited < (d.waitSeconds ?? 15); waited++) {
    if ((await d.portless.inspect()).proxy === "running") return null;
    await sleep(1000);
  }
  return "The proxy was started, but it doesn't answer.";
}

/**
 * Adds the proxy's CA to the trusted ones: checked first (the one Kinbot made, by fingerprint, or one with the name constraint),
 * then installed by the fixed root steps (Linux) or in the person's own keychain (macOS), and in Chrome's own store when there is
 * one. What is about to be added is written in the record first. Returns the failure, or null.
 */
async function trustCa(
  d: SetupDeps,
  journal: ReturnType<typeof createJournal>,
  readCa: typeof readVerifiedCa,
  expected: { fingerprint: string; pem: string },
  say: (line: string) => void,
  tool: (name: string) => string | null,
): Promise<string | null> {
  const judged = judgeCa(d, readCa, expected);
  if (!judged.ok) return judged.line;
  const ca = judged.ca; // Kinbot's own bytes, from memory: root is handed these, nothing is read from the folder
  const fingerprint = ca.info.fingerprint;
  if (d.platform === "darwin") {
    journal.changes.trust = { kind: "mac", fingerprint, nss: false };
    journal.note();
    journal.undo.push({
      label: "the certificate in your keychain",
      key: "trust",
      run: () => removeMacTrust({ home: d.home, pem: ca.pem, exec: rawOf(d).exec }),
    });
    try {
      await installMacTrust({ home: d.home, pem: ca.pem, exec: d.exec });
    } catch (error) {
      return `The certificate couldn't be added to your keychain (${message(error)}).`;
    }
    return null;
  }
  const store = (d.trustStore ?? (() => linuxTrustStore()))();
  if (!store || store.kind !== "linux")
    return "This computer keeps its trusted certificates somewhere Kinbot doesn't know, so the certificate can't be added.";
  journal.changes.trust = { kind: "linux", file: store.file, fingerprint, nss: false };
  journal.note();
  journal.undo.push({
    label: "the certificate among the trusted ones",
    key: "trust",
    run: () => removeLinuxTrust({ elevate: rawOf(d).elevate, store, tool }),
  });
  try {
    await installLinuxTrust({ elevate: d.elevate, store, pem: ca.pem, tool });
  } catch (error) {
    return `The certificate couldn't be added to the trusted ones (${message(error)}).`;
  }
  const nss = await addNss({ home: d.home, pem: ca.pem, exec: d.exec, tool });
  if (nss) {
    journal.changes.trust = { kind: "linux", file: store.file, fingerprint, nss: true };
    journal.note();
    journal.undo.push({
      label: "the certificate in Chrome's own store",
      key: "trust",
      run: () => removeNss({ home: d.home, exec: rawOf(d).exec, tool }),
    });
    say("The certificate was added to Chrome's own store too.");
  }
  return null;
}

// ---------- taking it away ----------

export type RemoveResult = { removed: string[]; kept: string[]; lines: string[] };

export type RemoveDeps = {
  kinbotHome: string;
  userHome?: string;
  portless: Portless;
  /** The ports of this install's gateways (the default and each profile's): the only ones a route may be removed for. */
  ports: number[];
  /** What a setup changed on the computer is undone too, when given and nothing else uses the proxy. Without it, only routes go. */
  undoChanges?: {
    elevate: Elevate;
    exec: Exec;
    stateDir: string;
    dataDir: string;
    platform?: NodeJS.Platform;
    tool?: (name: string) => string | null;
    trustStore?: () => ReturnType<typeof linuxTrustStore>;
    /** Reads `net.ipv4.ip_unprivileged_port_start` (a seam for a test). */
    portStart?: () => number | null;
    /** Reads and checks the CA in `stateDir` (a seam for a test). */
    readCa?: typeof readVerifiedCa;
  };
};

/**
 * Removes the routes Kinbot added, and nothing else: a name has to be `kinbot` or `<label>.kinbot`, still go to a port of this
 * install's gateways, and be a route no running program holds. The proxy is shared: when Kinbot started it and no other route
 * is left, it is stopped and what its setup changed is put back (one password again, for the root part); otherwise it keeps running.
 */
export async function removeAddress(d: RemoveDeps): Promise<RemoveResult> {
  const record = readRecord(d.kinbotHome, d.userHome);
  const lines: string[] = [];
  if (!record) return { removed: [], kept: [], lines: [`${PRODUCT_NAME} had no name of its own set up.`] };
  const state = await d.portless.inspect();
  const removed: string[] = [];
  const kept: string[] = [];
  const left: AddressRecord["routes"] = [];
  for (const route of record.routes) {
    const host = hostnameOf(route.name);
    const live = state.routes.find((r) => r.hostname === host);
    if (!live) {
      removed.push(host);
    } else if (live.port !== route.port || live.pid > 0 || !d.ports.includes(route.port)) {
      kept.push(host);
      left.push(route);
      lines.push(`${host} goes somewhere else now, so it was left alone.`);
    } else {
      try {
        await d.portless.unalias(route.name);
        removed.push(host);
      } catch (error) {
        kept.push(host);
        left.push(route);
        lines.push(`${host} couldn't be removed (${message(error)}).`);
      }
    }
  }
  for (const host of removed) lines.push(`Removed the name ${host}.`);
  if (kept.length) {
    writeRecord(d.kinbotHome, { ...record, routes: left }, d.userHome);
    return { removed, kept, lines };
  }

  const changed = Object.keys(record.changes).length > 0;
  const others = (await d.portless.inspect()).routes.filter((r) => !removed.includes(r.hostname));
  if (record.proxy !== "installed" || !changed || !d.undoChanges) {
    clearRecord(d.kinbotHome, d.userHome);
    if (record.proxy === "reused" && record.changes.trust)
      lines.push("The certificate it added stays: it is the proxy's, and other programs use it.");
    if (record.proxy === "installed" && changed && !d.undoChanges)
      lines.push("The proxy and what was set up for it stay; `kinbot address remove` puts them back.");
    return { removed, kept, lines };
  }
  if (others.length) {
    // The record stays, with no routes, so a later `address remove` (once the others are gone) can still put the setup back.
    writeRecord(d.kinbotHome, { ...record, routes: [] }, d.userHome);
    lines.push(
      `The proxy keeps running, with the setup Kinbot made for it: ${others.length} other name${others.length > 1 ? "s use" : " uses"} it.`,
    );
    return { removed, kept, lines };
  }
  const rest = await undoSetup(record, d.undoChanges, d.userHome ?? homedir(), lines);
  if (rest === null) clearRecord(d.kinbotHome, d.userHome);
  else writeRecord(d.kinbotHome, { ...record, routes: [], changes: rest }, d.userHome);
  return { removed, kept, lines };
}

/** Puts back what a setup changed. Returns what is still to undo (null when all is), after saying what happened and what to do by hand. */
async function undoSetup(
  record: AddressRecord,
  u: NonNullable<RemoveDeps["undoChanges"]>,
  userHome: string,
  lines: string[],
): Promise<Changes | null> {
  const platform = u.platform ?? process.platform;
  const tool = u.tool ?? ((name: string) => systemTool(name));
  const rest: Changes = {};
  const c = record.changes;
  if (c.unit) {
    if (c.unit.kind === "systemd") {
      const systemctl = tool("systemctl");
      if (systemctl) {
        await u.exec(systemctl, ["--user", "disable", "--now", PROXY_UNIT]).catch(() => {});
        rmSync(proxyUnitFile(userHome), { force: true });
        await u.exec(systemctl, ["--user", "daemon-reload"]).catch(() => {});
      }
    } else {
      const { guiDomain } = await import("./fork-launchd.mts");
      await u.exec("launchctl", ["bootout", `${guiDomain()}/${MAC_AGENT_LABEL}`]).catch(() => {});
      rmSync(macAgentFile(userHome), { force: true });
    }
    lines.push("Stopped the proxy Kinbot started and removed its service.");
  }
  if (c.unit || c.copy) {
    rmSync(path.join(u.dataDir, "portless"), { recursive: true, force: true });
    rmSync(path.join(u.dataDir, "bun"), { recursive: true, force: true });
    rmSync(path.join(u.dataDir, "bun.sha256"), { force: true });
  }
  const needsRoot = platform === "linux" && (c.sysctl || (c.trust && c.trust.kind === "linux"));
  let asked = false;
  try {
    if (needsRoot) {
      asked = true;
      if (!(await u.elevate.ask())) {
        lines.push(
          "The password wasn't given, so the changes that need it were left: run `kinbot address remove` again to put them back.",
        );
        if (c.sysctl) rest.sysctl = c.sysctl;
        if (c.trust) rest.trust = c.trust;
        return rest;
      }
    }
    if (c.trust) {
      try {
        let tookOut = true;
        if (c.trust.kind === "mac") {
          const pem = readFileSync(path.join(u.stateDir, "ca.pem"), "utf8");
          const info = (u.readCa ?? readVerifiedCa)(u.stateDir).info;
          if (info.fingerprint === c.trust.fingerprint) await removeMacTrust({ home: userHome, pem, exec: u.exec });
          else tookOut = false;
        } else {
          const store = (u.trustStore ?? (() => linuxTrustStore()))();
          if (store?.kind === "linux" && store.file === c.trust.file)
            await removeLinuxTrust({ elevate: u.elevate, store, tool });
          else tookOut = false;
          if (c.trust.nss) await removeNss({ home: userHome, exec: u.exec, tool });
        }
        lines.push(
          tookOut
            ? "Took the certificate out of the trusted ones."
            : "The certificate among the trusted ones isn't where Kinbot put it, so it was left alone.",
        );
      } catch (error) {
        rest.trust = c.trust;
        lines.push(`The certificate couldn't be taken out (${message(error)}); run \`kinbot address remove\` again.`);
      }
    }
    if (c.sysctl) {
      try {
        const sysctl = tool("sysctl");
        const rm = tool("rm");
        const current = (u.portStart ?? readPortStart)();
        if (!sysctl || !rm) throw new Error("a system program is missing");
        await u.elevate.run([rm, "-f", c.sysctl.file]);
        // Put back only while it is still the value Kinbot set (someone else may have changed it since), and only a value that is a
        // plausible old one: what root writes is never taken from a file unchecked.
        if (current === PROXY_PORT && sysctlValueOk(c.sysctl.previous))
          await u.elevate.run([sysctl, "-w", `${SYSCTL_KEY}=${c.sysctl.previous}`]);
        lines.push("Put the setting for port 443 back as it was.");
      } catch (error) {
        rest.sysctl = c.sysctl;
        lines.push(
          `The setting for port 443 couldn't be put back (${message(error)}); run \`kinbot address remove\` again.`,
        );
      }
    }
  } finally {
    if (asked) await u.elevate.drop().catch(() => {});
  }
  if (c.ca && !rest.trust) {
    // Only the certificate Kinbot made, by its fingerprint: a different one in that folder is someone's, and stays.
    let same = false;
    try {
      same = (u.readCa ?? readVerifiedCa)(u.stateDir).info.fingerprint === c.ca.fingerprint;
    } catch {
      same = !existsSync(path.join(u.stateDir, "ca.pem"));
    }
    if (same) {
      removeCaFiles(u.stateDir);
      lines.push("Removed the certificate Kinbot made for the proxy.");
    } else lines.push("The certificate in portless's folder isn't the one Kinbot made, so it was left alone.");
  } else if (c.ca) rest.ca = c.ca;
  return Object.keys(rest).length ? rest : null;
}

// ---------- what the Health page and `kinbot doctor` say ----------

export type AddressReport = {
  /** A name was set up here (or PORTLESS_URL names one). */
  configured: boolean;
  url: string | null;
  fallback: string;
  proxy: "running" | "stopped" | "unknown";
  route: "ok" | "missing" | "elsewhere" | "unknown";
  trusted: boolean | null;
  /** Everything works: the name can be given out. */
  ready: boolean;
  routes: string[];
};

/** `work.kinbot` out of `https://work.kinbot.localhost`; null for anything that isn't a name under `.localhost`. */
function nameOf(value: string | undefined): string | null {
  const origin = safeAddress(value);
  return origin ? new URL(origin).hostname.slice(0, -".localhost".length) : null;
}

export async function addressReport({
  kinbotHome,
  userHome,
  port,
  portless,
  env = process.env,
}: {
  kinbotHome: string;
  userHome?: string;
  port: number;
  portless: Portless | null;
  env?: NodeJS.ProcessEnv;
}): Promise<AddressReport> {
  const stored = readRecord(kinbotHome, userHome);
  const record = stored && stored.routes.length ? stored : null; // a record with no routes only remembers what to put back
  // The address is built here from the fixed name and the proxy's port; a record or a variable only gives the port and the scheme.
  const own = safeAddress(env.PORTLESS_URL);
  const url = record ? recordUrl(record) : own;
  const base = { fallback: fallbackUrl(port), url, routes: [] as string[] };
  if (!record && !own)
    return { ...base, configured: false, proxy: "unknown", route: "unknown", trusted: null, ready: false };
  if (!portless) return { ...base, configured: true, proxy: "unknown", route: "unknown", trusted: null, ready: false };
  const state = await portless.inspect();
  // A profile's gateway has no record of its own: its name is the host of its PORTLESS_URL, minus the proxy's `.localhost`.
  const ownName = nameOf(env.PORTLESS_URL);
  const mine = (record?.routes ?? (ownName ? [{ name: ownName, port }] : [])).map((r) => ({
    ...r,
    host: hostnameOf(r.name),
  }));
  const live = mine.map((r) => state.routes.find((x) => x.hostname === r.host));
  const main = live[0];
  const route: AddressReport["route"] =
    !state.available || !mine.length ? "unknown" : !main ? "missing" : main.port !== mine[0].port ? "elsewhere" : "ok";
  const proxy = state.proxy;
  return {
    ...base,
    configured: true,
    proxy,
    route,
    trusted: state.https === false ? true : state.trusted,
    ready: proxy === "running" && route === "ok" && state.trusted !== false,
    routes: mine.map((r) => r.host),
  };
}

/**
 * Whether the gateway answers through the name: `curl` checks the certificate against the system's trusted ones, as a browser
 * would. null when there is no curl to ask: that is "not verified", never a yes.
 */
export function probeWithCurl(url: string, curl: string | null = systemTool("curl")): boolean | null {
  if (!curl) return null;
  try {
    execFileSync(curl, ["-fsS", "--max-time", "5", "-o", "/dev/null", `${url}/api/health`], {
      stdio: "ignore",
      timeout: 8000,
      env: { ...SAFE_ENV },
    });
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? null : false;
  }
}
