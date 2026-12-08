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
import { PORTLESS_VERSION } from "./fork-portless-copy.mts";
import type { run } from "./release.mts";

export { PORTLESS_VERSION };
type Exec = typeof run;

/** The route Kinbot's own gateway gets: `kinbot` + the proxy's `.localhost` is https://kinbot.localhost. */
export const ADDRESS_NAME = "kinbot";
export const PROXY_PORT = 443;
export const SYSCTL_FILE = "/etc/sysctl.d/99-kinbot-portless.conf";
export const SYSCTL_KEY = "net.ipv4.ip_unprivileged_port_start";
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
  /** The CA Kinbot made itself (name-constrained), in the proxy's state folder. */
  ca?: { created: boolean };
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
    const previous = int(c.sysctl?.previous, 0, 65535);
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
    if (c.ca?.created === true) changes.ca = { created: true };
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

/** The place Kinbot's copy of portless goes, outside Kinbot's runtime folder: XDG_DATA_HOME or `~/.local/share`. */
export const dataDirOf = (env: NodeJS.ProcessEnv = process.env, home = homedir()) =>
  path.join(env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share"), "kinbot");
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
    exec(bun, [entry, ...args], { env: portlessEnv(env), timeout: options.timeout ?? 20_000 });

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
 * the CA is), so it needs no root to start and gives root nothing to run. Before every start `kinbot address verify-copy` checks the
 * copy of portless it runs against the pinned digest and puts it back from the release when it differs (a start that can't is refused).
 */
export function proxyUnit({
  bun,
  entry,
  home,
  cli,
  kinbotHome,
  port = PROXY_PORT,
}: {
  bun: string;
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
Environment=${unitQuote(`HOME=${home}`)}
Environment=${unitQuote(`PORTLESS_STATE_DIR=${path.join(home, ".portless")}`)}
Environment=${unitQuote(`THREEBOT_HOME=${kinbotHome}`)}
Environment=PORTLESS_SYNC_HOSTS=0
ExecStartPre=${[bun, "--no-env-file", cli, "address", "verify-copy"].map(unitQuote).join(" ")}
ExecStart=${[bun, ...proxyArgs(entry, { port })].map(unitQuote).join(" ")}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
`;
}
export const proxyUnitFile = (home: string) => path.join(home, ".config", "systemd", "user", PROXY_UNIT);

/**
 * A launchd agent for the proxy on a Mac. macOS lets a program that isn't root take 443 on the wildcard address, which is what
 * `--unprivileged` binds (and only people on this computer may talk to it), so the agent needs no root either.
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
${[bun, ...proxyArgs(entry, { port, unprivileged: true })].map((arg) => `      <string>${xml(arg)}</string>`).join("\n")}
    </array>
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
  bun: string;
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
  /** The CA of the proxy's state folder, made (name-constrained) when none is there; and read back, checked. */
  makeCa?: (stateDir: string) => boolean;
  readCa?: typeof readVerifiedCa;
  /** Where the system keeps trusted CAs (Linux). */
  trustStore?: () => ReturnType<typeof linuxTrustStore>;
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

type Undo = { label: string; run: () => Promise<void> };

/**
 * Sets the name up once. Order matters: the proxy first (reused when one runs), then the trust, then the route. Every refusal
 * comes back as a reason and plain lines, never a thrown error, and everything this run changed is undone first (the `sudo`
 * session is ended afterwards, `sudo -k`, whatever happened).
 */
export async function setupAddress(d: SetupDeps): Promise<SetupResult> {
  const undo: Undo[] = [];
  let asked = false;
  try {
    const result = await runSetup(d, undo, () => (asked = true));
    if (result.ok) return result;
    // What was undone goes before the last line, which says where Kinbot still is.
    const undone = await rollback(undo);
    return { ...result, lines: [...result.lines.slice(0, -1), ...undone, ...result.lines.slice(-1)] };
  } catch (error) {
    const lines = await rollback(undo);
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
    if (asked) await d.elevate.drop().catch(() => {});
  }
}

/** Undoes what this run did, last first. Each step is tried even if one fails; what it says is only what actually happened. */
async function rollback(undo: Undo[]): Promise<string[]> {
  const lines: string[] = [];
  for (const step of undo.toReversed()) {
    try {
      await step.run();
      lines.push(`Undone: ${step.label}.`);
    } catch (error) {
      lines.push(`Couldn't undo ${step.label} (${message(error)}); you may need to do it by hand.`);
    }
  }
  return lines;
}

async function runSetup(d: SetupDeps, undo: Undo[], askedPassword: () => void): Promise<SetupResult> {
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

  const changes: Changes = { ...record?.changes };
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
    if (state.https && state.trusted === false) {
      for (const line of whatWillChange(d.platform, { needsProxy: false, needsTrust: true, needsPorts: false }))
        say(line);
      if (d.platform === "linux" && !(await sudoAsk())) return denied();
      const failed = await trustCa(d, undo, changes, readCa, say, tool);
      if (failed) return stay("trust-failed", failed);
      if ((await d.portless.inspect()).trusted !== true)
        return stay("trust-failed", "The certificate was added, but this computer still doesn't trust it.");
    }
  } else {
    // Never a second proxy: if something already holds the port, it is not ours to replace.
    if (await busy(PROXY_PORT))
      return stay(
        "port-busy",
        `Another program already uses port ${PROXY_PORT} on this computer, so the name can't be set up.`,
      );
    proxy = "installed";
    const systemctl = tool("systemctl");
    if (d.platform === "linux" && !(systemctl && (await userBusOk(d, systemctl))))
      return stay("unsupported", "This computer has no per-user background services (systemd), which the name needs.");
    const current = (d.portStart ?? readPortStart)();
    const needsPorts = d.platform === "linux" && current !== null && current > PROXY_PORT;
    for (const line of whatWillChange(d.platform, { needsProxy: true, needsTrust: state.trusted !== true, needsPorts }))
      say(line);
    if (d.platform === "linux" && !(await sudoAsk())) return denied();

    // The CA first, so the proxy keeps the one made here (with its name constraint) and never makes an unconstrained one.
    let created: boolean;
    try {
      created = (d.makeCa ?? createConstrainedCa)(d.stateDir);
    } catch (error) {
      return stay("proxy-failed", `The certificate couldn't be made (${message(error)}).`);
    }
    if (created) {
      changes.ca = { created: true };
      undo.push({ label: "the certificate made for the proxy", run: async () => removeCaFiles(d.stateDir) });
    }
    if (d.platform === "linux" && needsPorts) {
      const failed = await setPortSetting(d, undo, changes, current!, tool);
      if (failed) return stay("proxy-failed", failed);
    }
    const started = await startProxy(d, undo, changes, tool, sleep);
    if (started) return stay("proxy-failed", started);
    state = await d.portless.inspect();
    if (state.proxy !== "running") return stay("proxy-failed", "The proxy was started, but it doesn't answer.");
    if (state.https !== false && state.trusted !== true) {
      const failed = await trustCa(d, undo, changes, readCa, say, tool);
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
  if (added) undo.push({ label: `the name ${hostname}`, run: () => d.portless.unalias(name).then(() => {}) });
  const https = state.https !== false;
  const proxyPort = state.proxyPort ?? PROXY_PORT;
  const next: AddressRecord = {
    proxy: record?.proxy === "installed" ? "installed" : proxy,
    proxyPort,
    https,
    routes: [{ name, port: d.port }, ...(record?.routes.filter((r) => r.name !== name) ?? [])],
    changes,
    at: (d.now?.() ?? new Date()).toISOString(),
  };
  try {
    writeRecord(d.kinbotHome, next, d.home);
  } catch (error) {
    return stay("route-failed", `What was set up couldn't be written down (${message(error)}).`);
  }
  const url = recordUrl(next);
  say(`The name ${url} now goes to ${PRODUCT_NAME}.`);
  return { ok: true, url, proxy, lines };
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

/** Writes the one system setting, as root with fixed text, and records what it was. Returns the failure, or null. */
async function setPortSetting(
  d: SetupDeps,
  undo: Undo[],
  changes: Changes,
  previous: number,
  tool: (name: string) => string | null,
): Promise<string | null> {
  const tee = tool("tee");
  const sysctl = tool("sysctl");
  const rm = tool("rm");
  if (!tee || !sysctl || !rm) return "A system program that sets port 443 free for you isn't where it should be.";
  const setting = `# Written by the Kinbot installer: lets programs of yours use port ${PROXY_PORT}, for https://kinbot.localhost.\n${SYSCTL_KEY}=${PROXY_PORT}\n`;
  // Written down first: if the next line fails halfway, the record still says what to put back.
  undo.push({
    label: "the setting for port 443",
    run: async () => {
      await d.elevate.run([rm, "-f", SYSCTL_FILE]);
      await d.elevate.run([sysctl, "-w", `${SYSCTL_KEY}=${previous}`]);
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
  changes.sysctl = { file: SYSCTL_FILE, previous };
  return null;
}

/** Starts the proxy as a service of the person and waits for it. Returns the failure, or null when it runs. */
async function startProxy(
  d: SetupDeps,
  undo: Undo[],
  changes: Changes,
  tool: (name: string) => string | null,
  sleep: (ms: number) => Promise<void>,
): Promise<string | null> {
  mkdirSync(path.join(d.home, ".portless"), { recursive: true, mode: 0o700 });
  if (d.platform === "darwin") {
    const file = macAgentFile(d.home);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, proxyPlist({ bun: d.bun, entry: d.entry, home: d.home }));
    const { loadLaunchAgent, guiDomain } = await import("./fork-launchd.mts");
    undo.push({
      label: "the proxy's background service",
      run: async () => {
        await d.exec("launchctl", ["bootout", `${guiDomain()}/${MAC_AGENT_LABEL}`]).catch(() => {});
        rmSync(file, { force: true });
      },
    });
    try {
      await loadLaunchAgent({ domain: guiDomain(), label: MAC_AGENT_LABEL, file, exec: d.exec });
    } catch (error) {
      return `The proxy couldn't be started (${message(error)}).`;
    }
    changes.unit = { kind: "launchd", file };
  } else {
    const systemctl = tool("systemctl");
    if (!systemctl) return "systemctl isn't in a system folder.";
    const file = proxyUnitFile(d.home);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, proxyUnit({ bun: d.bun, entry: d.entry, home: d.home, cli: d.cli, kinbotHome: d.kinbotHome }));
    undo.push({
      label: "the proxy's background service",
      run: async () => {
        await d.exec(systemctl, ["--user", "disable", "--now", PROXY_UNIT]).catch(() => {});
        await d.exec(systemctl, ["--user", "reset-failed", PROXY_UNIT]).catch(() => {});
        rmSync(file, { force: true });
        await d.exec(systemctl, ["--user", "daemon-reload"]).catch(() => {});
      },
    });
    try {
      await d.exec(systemctl, ["--user", "daemon-reload"]);
      await d.exec(systemctl, ["--user", "enable", "--now", PROXY_UNIT]);
    } catch (error) {
      return `The proxy couldn't be started (${message(error)}).`;
    }
    changes.unit = { kind: "systemd", file };
  }
  for (let waited = 0; waited < (d.waitSeconds ?? 15); waited++) {
    if ((await d.portless.inspect()).proxy === "running") return null;
    await sleep(1000);
  }
  return "The proxy was started, but it doesn't answer.";
}

/**
 * Adds the proxy's CA to the trusted ones: checked first, then installed by the fixed root steps (Linux) or in the person's own
 * keychain (macOS), and in Chrome's own store when there is one. Returns the failure, or null.
 */
async function trustCa(
  d: SetupDeps,
  undo: Undo[],
  changes: Changes,
  readCa: typeof readVerifiedCa,
  say: (line: string) => void,
  tool: (name: string) => string | null,
): Promise<string | null> {
  let ca: ReturnType<typeof readVerifiedCa>;
  try {
    ca = readCa(d.stateDir);
  } catch (error) {
    return `The proxy's certificate can't be trusted: ${message(error)}.`;
  }
  const fingerprint = ca.info.fingerprint;
  if (d.platform === "darwin") {
    undo.push({
      label: "the certificate in your keychain",
      run: () => removeMacTrust({ home: d.home, pem: ca.pem, exec: d.exec }),
    });
    try {
      await installMacTrust({ home: d.home, pem: ca.pem, exec: d.exec });
    } catch (error) {
      return `The certificate couldn't be added to your keychain (${message(error)}).`;
    }
    changes.trust = { kind: "mac", fingerprint, nss: false };
    return null;
  }
  const store = (d.trustStore ?? (() => linuxTrustStore()))();
  if (!store || store.kind !== "linux")
    return "This computer keeps its trusted certificates somewhere Kinbot doesn't know, so the certificate can't be added.";
  undo.push({
    label: "the certificate among the trusted ones",
    run: () => removeLinuxTrust({ elevate: d.elevate, store, tool }),
  });
  try {
    await installLinuxTrust({ elevate: d.elevate, store, pem: ca.pem, tool });
  } catch (error) {
    return `The certificate couldn't be added to the trusted ones (${message(error)}).`;
  }
  const nss = await addNss({ home: d.home, pem: ca.pem, exec: d.exec, tool });
  if (nss) {
    undo.push({
      label: "the certificate in Chrome's own store",
      run: () => removeNss({ home: d.home, exec: d.exec, tool }),
    });
    say("The certificate was added to Chrome's own store too.");
  }
  changes.trust = { kind: "linux", file: store.file, fingerprint, nss };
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

  const others = (await d.portless.inspect()).routes.filter((r) => !removed.includes(r.hostname));
  const changed = Object.keys(record.changes).length > 0;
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
  const rest = await undoSetup(record, d.undoChanges, d.userHome ?? homedir(), d.kinbotHome, lines);
  if (rest === null) clearRecord(d.kinbotHome, d.userHome);
  else writeRecord(d.kinbotHome, { ...record, routes: [], changes: rest }, d.userHome);
  return { removed, kept, lines };
}

/** Puts back what a setup changed. Returns what is still to undo (null when all is), after saying what happened and what to do by hand. */
async function undoSetup(
  record: AddressRecord,
  u: NonNullable<RemoveDeps["undoChanges"]>,
  userHome: string,
  kinbotHome: string,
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
    rmSync(path.join(u.dataDir, "portless"), { recursive: true, force: true });
    lines.push("Stopped the proxy Kinbot started and removed its service.");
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
        if (c.trust.kind === "mac") {
          const pem = readFileSync(path.join(u.stateDir, "ca.pem"), "utf8");
          const info = readVerifiedCa(u.stateDir).info;
          if (info.fingerprint === c.trust.fingerprint) await removeMacTrust({ home: userHome, pem, exec: u.exec });
        } else {
          const store = (u.trustStore ?? (() => linuxTrustStore()))();
          if (store?.kind === "linux" && store.file === c.trust.file)
            await removeLinuxTrust({ elevate: u.elevate, store, tool });
          if (c.trust.nss) await removeNss({ home: userHome, exec: u.exec, tool });
        }
        lines.push("Took the certificate out of the trusted ones.");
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
        // Put back only while it is still the value Kinbot set: someone else may have changed it since.
        if (current === PROXY_PORT) await u.elevate.run([sysctl, "-w", `${SYSCTL_KEY}=${c.sysctl.previous}`]);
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
  if (c.ca?.created && !rest.trust) {
    removeCaFiles(u.stateDir);
    lines.push("Removed the certificate Kinbot made for the proxy.");
  } else if (c.ca) rest.ca = c.ca;
  void kinbotHome;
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
