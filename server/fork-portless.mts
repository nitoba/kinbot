// fork: Kinbot's own name on this computer, https://kinbot.localhost, served by a portless proxy (issue #88, part 2).
//
// The gateway keeps its own port and its own service (http://127.0.0.1:3780 never stops working). The name is a second way in: a
// portless proxy on 443 passes `kinbot.localhost` to that port, and the gateway accepts the name (PORTLESS_URL, see
// server/fork-local-names.mts). This file sets that up once and tells the truth about it afterwards:
//   - A portless proxy that already runs (another project's) is reused as it is. Kinbot adds one route to it and never starts a
//     second proxy, never stops, restarts or cleans one, and never touches a route it did not add (`address.json` lists ours).
//   - Without one, the proxy is installed as a background service of the person, after ONE administrator prompt (sudo): the
//     proxy's CA goes into the system trust store, and on Linux the system lets a user program take port 443.
//   - portless runs under Bun here, not Node 24: `--version`, `list`, `get`, `doctor`, `alias`, `trust` and `proxy start` were
//     all tried without a `node` on PATH (docs/install.md, "The address"). Its own `service install` is not used: under Bun it
//     writes `/usr/bin/env node` into the unit, and a root unit that runs a script in the person's home hands root to anything
//     that can write there (a bot, for one). The unit written here runs as the person, never as root.
//   - Anything that fails leaves Kinbot where it was: http://127.0.0.1:3780, in words a non-technical person can read.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import net from "node:net";
import path from "node:path";
import { PRODUCT_NAME } from "../shared/brand.mts";
import type { run } from "./release.mts";

type Exec = typeof run;

/** The portless this Kinbot is made for; `server/package.json` pins the same version (the test compares them). */
export const PORTLESS_VERSION = "0.19.0";
/** The route Kinbot's own gateway gets: `kinbot` + the proxy's `.localhost` is https://kinbot.localhost. */
export const ADDRESS_NAME = "kinbot";
export const PROXY_PORT = 443;
export const SYSCTL_FILE = "/etc/sysctl.d/99-kinbot-portless.conf";
export const MAC_AGENT_LABEL = "tools.kinbot.portless";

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

/** What Kinbot wrote down about the name it set up: the only routes it may ever remove. */
export type AddressRecord = {
  url: string;
  /** The route's name in portless terms: `kinbot`, `work.kinbot`. */
  routes: { name: string; port: number }[];
  proxy: "reused" | "installed";
  at: string;
};

export type SetupResult =
  | { ok: true; url: string; proxy: "reused" | "installed"; lines: string[] }
  | { ok: false; reason: Reason; lines: string[] };
export type Reason =
  | "disabled"
  | "unsupported"
  | "no-bun"
  | "no-terminal"
  | "password-refused"
  | "port-busy"
  | "name-taken"
  | "trust-failed"
  | "proxy-failed"
  | "route-failed"
  | "not-answering";

// ---------- where things live ----------

export const dataDirOf = (env: NodeJS.ProcessEnv = process.env, home = homedir()) =>
  path.join(env.XDG_DATA_HOME?.trim() || path.join(home, ".local", "share"), "kinbot");
export const recordFile = (kinbotHome: string) => path.join(kinbotHome, "address.json");

export function readRecord(kinbotHome: string): AddressRecord | null {
  try {
    const value = JSON.parse(readFileSync(recordFile(kinbotHome), "utf8"));
    if (!value || typeof value.url !== "string" || !Array.isArray(value.routes)) return null;
    return {
      url: value.url,
      routes: value.routes.filter((r: any) => r && typeof r.name === "string" && Number.isInteger(r.port)),
      proxy: value.proxy === "installed" ? "installed" : "reused",
      at: String(value.at ?? ""),
    };
  } catch {
    return null;
  }
}
export function writeRecord(kinbotHome: string, record: AddressRecord) {
  mkdirSync(kinbotHome, { recursive: true });
  const file = recordFile(kinbotHome);
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  renameSync(temp, file);
}

/** A route's name for a profile: `work.kinbot` is https://work.kinbot.localhost. null for an id that isn't a plain label. */
export function profileRouteName(id: string): string | null {
  return /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(id) && id !== ADDRESS_NAME ? `${id}.${ADDRESS_NAME}` : null;
}
export const hostnameOf = (name: string, tld = "localhost") => `${name}.${tld}`;
/** `https://kinbot.localhost`, with the proxy's port only when it isn't the scheme's own. */
export function addressUrl(
  name: string,
  { https = true, port = PROXY_PORT }: { https?: boolean; port?: number | null } = {},
) {
  const own = https ? 443 : 80;
  return `${https ? "https" : "http"}://${hostnameOf(name)}${port && port !== own ? `:${port}` : ""}`;
}
export const fallbackUrl = (port: number) => `http://127.0.0.1:${port}`;

// ---------- running portless ----------

/** The portless package inside this Kinbot: a release installs it with the server's dependencies, a checkout has it at the root. */
export function bundledPortless(serverDir: string): string {
  const own = path.join(serverDir, "node_modules", "portless");
  return existsSync(path.join(own, "dist", "cli.js")) ? own : path.join(serverDir, "..", "node_modules", "portless");
}

/**
 * A copy of the portless package where nothing Kinbot does to its own folders can break it: the proxy's service points at the
 * copy, and a Kinbot update (a new versions/<v> folder) or `kinbot uninstall` (the whole runtime folder) would otherwise leave a
 * service that other projects share running a file that is gone. portless has no dependencies, so the folder is the program.
 */
export function stableEntry({ bundled, dataDir }: { bundled: string; dataDir: string }): string {
  const target = path.join(dataDir, "portless", PORTLESS_VERSION);
  const entry = path.join(target, "dist", "cli.js");
  if (existsSync(entry)) return entry;
  if (!existsSync(path.join(bundled, "dist", "cli.js"))) throw new Error(`portless isn't installed in ${bundled}`);
  const staging = `${target}.staging-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(bundled, staging, { recursive: true, dereference: true });
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  return entry;
}

/**
 * The environment portless gets: the person's own, minus PORTLESS_URL, which is the gateway's name for itself (the CLI copies it from
 * `.env`) and nothing portless should read. PORTLESS_STATE_DIR and the rest stay: they are how the person chose to run portless.
 */
export function portlessEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined && key !== "PORTLESS_URL") out[key] = value;
  return { ...out, ...extra };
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
  const call = (args: string[], options: { timeout?: number; env?: Record<string, string> } = {}) =>
    exec(bun, [entry, ...args], { env: portlessEnv(env, options.env), timeout: options.timeout ?? 20_000 });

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
    /** Adds the proxy's CA to the system trust store. It asks for the administrator password itself, once; nothing when already trusted. */
    trust: () => exec(bun, [entry, "trust"], { env: portlessEnv(env), stdio: "inherit", timeout: 180_000 }),
  };
}
export type Portless = ReturnType<typeof createPortless>;

// ---------- the proxy as the person's own service ----------

const unitQuote = (value: string) =>
  /[\s"\\]/.test(value) ? `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"` : value;
const xml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The proxy's command line: in the foreground (the service manager keeps it), HTTPS, the CA's trust done earlier by `trust`. */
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
 * A systemd user unit for the proxy. It runs as the person (`systemctl --user`), with the person's own state folder
 * (`~/.portless`, where the CA and the routes are), so it needs no root to start and gives root nothing to run.
 */
export function proxyUnit({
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
  return `[Unit]
Description=Portless HTTPS proxy for Kinbot's name (kinbot.localhost)
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=simple
Environment=${unitQuote(`HOME=${home}`)}
Environment=${unitQuote(`PORTLESS_STATE_DIR=${path.join(home, ".portless")}`)}
Environment=PORTLESS_SYNC_HOSTS=0
ExecStart=${[bun, ...proxyArgs(entry, { port })].map(unitQuote).join(" ")}
Restart=on-failure
RestartSec=2

[Install]
WantedBy=default.target
`;
}
export const PROXY_UNIT = "kinbot-portless.service";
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
  entry: string;
  exec: Exec;
  /** Reads and sets `net.ipv4.ip_unprivileged_port_start` (Linux). */
  portStart?: () => number | null;
  /** Something answers on this port of the loopback (a seam for a test). */
  busy?: (port: number) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  /** The programs it runs: the paths the gateway trusts (fork-binaries), by name. */
  tool?: (name: string) => string;
  /** How many seconds to wait for the proxy after starting it. */
  waitSeconds?: number;
  /** The clock (a test). */
  now?: () => Date;
};

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const fail = (reason: Reason, ...lines: string[]): SetupResult => ({ ok: false, reason, lines });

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
  if (needsTrust)
    lines.push("  - the certificate that makes the lock appear in the browser is added to the trusted ones;");
  if (needsPorts && platform === "linux")
    lines.push(
      "  - programs of yours are allowed to use port 443, the one web addresses use (a setting in " +
        SYSCTL_FILE +
        ");",
    );
  if (needsProxy)
    lines.push("  - a small program starts with your computer and sends that address to " + PRODUCT_NAME + ".");
  lines.push(`${PRODUCT_NAME} keeps working at its old address in any case.`);
  return lines;
}

/**
 * Sets the name up once. Order matters: the proxy first (reused when one runs), then the route, then a check that the name answers.
 * Every refusal comes back as a reason and plain lines, never a thrown error, so the installer can fall back and say why.
 */
export async function setupAddress(d: SetupDeps): Promise<SetupResult> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const tool = d.tool ?? ((name: string) => name);
  const busy = d.busy ?? portBusy;
  const lines: string[] = [];
  const say = (line: string) => lines.push(line);
  const old = fallbackUrl(d.port);
  const stay = (reason: Reason, ...why: string[]) =>
    fail(reason, ...why, `${PRODUCT_NAME} still opens at ${old}, as before.`);
  if (d.platform !== "linux" && d.platform !== "darwin")
    return stay("unsupported", "A name instead of a port number isn't available on this system yet.");

  let state = await d.portless.inspect();
  if (!state.available) return stay("no-bun", "The program that makes the name couldn't run here.");
  const record = readRecord(d.kinbotHome);
  const name = ADDRESS_NAME;
  const hostname = hostnameOf(name);

  // The name must be free, or already ours (a second run of the installer).
  const existing = state.routes.find((r) => r.hostname === hostname);
  const ours = record?.routes.some((r) => r.name === name);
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

  let proxy: "reused" | "installed" = "reused";
  if (state.proxy === "running") {
    say(
      `A proxy for local names is already running on this computer${state.proxyPort ? ` (port ${state.proxyPort})` : ""}. ${PRODUCT_NAME} will use it and leave it as it is.`,
    );
    if (state.https && state.trusted === false) {
      for (const line of whatWillChange(d.platform, { needsProxy: false, needsTrust: true, needsPorts: false }))
        say(line);
      const trusted = await trust(d, say);
      if (trusted) return stay(trusted.reason, ...trusted.lines);
    }
  } else {
    // Never a second proxy: if something already holds the port, it is not ours to replace.
    if (await busy(PROXY_PORT))
      return stay(
        "port-busy",
        `Another program already uses port ${PROXY_PORT} on this computer, so the name can't be set up.`,
      );
    proxy = "installed";
    const needsPorts =
      d.platform === "linux" &&
      (d.portStart ?? readPortStart)() !== null &&
      (d.portStart ?? readPortStart)()! > PROXY_PORT;
    for (const line of whatWillChange(d.platform, { needsProxy: true, needsTrust: state.trusted !== true, needsPorts }))
      say(line);
    const installed = await installProxy(d, state, needsPorts, say, sleep, tool);
    if (installed) return stay(installed.reason, ...installed.lines);
    state = await d.portless.inspect();
    if (state.proxy !== "running") return stay("proxy-failed", "The proxy was started, but it doesn't answer.");
  }

  try {
    await d.portless.alias(name, d.port);
  } catch (error) {
    return stay("route-failed", `The name couldn't be registered (${message(error)}).`);
  }
  const url = addressUrl(name, { https: state.https !== false, port: state.proxyPort });
  writeRecord(d.kinbotHome, {
    url,
    routes: [{ name, port: d.port }, ...(record?.routes.filter((r) => r.name !== name) ?? [])],
    proxy: record?.proxy === "installed" ? "installed" : proxy,
    at: (d.now?.() ?? new Date()).toISOString(),
  });
  say(`The name ${url} now goes to ${PRODUCT_NAME}.`);
  return { ok: true, url, proxy, lines };
}

/** The CA into the system's trusted ones. portless asks for the password itself. Returns the failure, or null. */
async function trust(d: SetupDeps, say: (line: string) => void): Promise<{ reason: Reason; lines: string[] } | null> {
  try {
    await d.portless.trust();
    return null;
  } catch (error) {
    say(message(error));
    return {
      reason: "trust-failed",
      lines: ["The certificate couldn't be added to the trusted ones, so the browser would warn about the address."],
    };
  }
}

/** Starts the proxy as a service of the person. Returns the failure, or null when it is running. */
async function installProxy(
  d: SetupDeps,
  state: Inspection,
  needsPorts: boolean,
  say: (line: string) => void,
  sleep: (ms: number) => Promise<void>,
  tool: (name: string) => string,
): Promise<{ reason: Reason; lines: string[] } | null> {
  const sudo = tool("sudo");
  const asked = async (): Promise<{ reason: Reason; lines: string[] } | null> => {
    // `sudo -v` is the one prompt; the commands after it ride on sudo's own memory of it. Without a terminal it fails at once.
    try {
      await d.exec(sudo, ["-v"], { stdio: "inherit", timeout: 180_000 });
      return null;
    } catch {
      return {
        reason: "password-refused",
        lines: ["The administrator password wasn't given (or this isn't a window where it can be asked)."],
      };
    }
  };

  if (d.platform === "darwin") {
    const trusted = state.trusted === true ? null : await trust(d, say);
    if (trusted) return trusted;
    const file = macAgentFile(d.home);
    mkdirSync(path.dirname(file), { recursive: true });
    mkdirSync(path.join(d.home, ".portless"), { recursive: true });
    writeFileSync(file, proxyPlist({ bun: d.bun, entry: d.entry, home: d.home }));
    try {
      const { loadLaunchAgent, guiDomain } = await import("./fork-launchd.mts");
      await loadLaunchAgent({ domain: guiDomain(), label: MAC_AGENT_LABEL, file, exec: d.exec });
    } catch (error) {
      return { reason: "proxy-failed", lines: [`The proxy couldn't be started (${message(error)}).`] };
    }
  } else {
    if (!(await hasSystemdUser(d, tool)))
      return {
        reason: "unsupported",
        lines: ["This computer has no per-user background services (systemd), which the name needs."],
      };
    const denied = await asked();
    if (denied) return denied;
    if (needsPorts) {
      // Fixed text only: root runs nothing that came from a file or a variable of the person's.
      const script = `printf '%s\\n' '# Written by the Kinbot installer: lets programs of yours use port ${PROXY_PORT}, for https://kinbot.localhost.' 'net.ipv4.ip_unprivileged_port_start=${PROXY_PORT}' > ${SYSCTL_FILE} && sysctl -w net.ipv4.ip_unprivileged_port_start=${PROXY_PORT}`;
      try {
        await d.exec(sudo, ["sh", "-c", script], { stdio: "inherit", timeout: 60_000 });
      } catch {
        return {
          reason: "proxy-failed",
          lines: ["The setting that lets programs of yours use port 443 couldn't be changed."],
        };
      }
      const now = (d.portStart ?? readPortStart)();
      if (now !== null && now > PROXY_PORT)
        return { reason: "proxy-failed", lines: ["The setting that lets programs of yours use port 443 didn't take."] };
    }
    if (state.trusted !== true) {
      const trusted = await trust(d, say);
      if (trusted) return trusted;
    }
    const unit = proxyUnitFile(d.home);
    mkdirSync(path.dirname(unit), { recursive: true });
    mkdirSync(path.join(d.home, ".portless"), { recursive: true });
    writeFileSync(unit, proxyUnit({ bun: d.bun, entry: d.entry, home: d.home }));
    const systemctl = tool("systemctl");
    try {
      await d.exec(systemctl, ["--user", "daemon-reload"]);
      await d.exec(systemctl, ["--user", "enable", "--now", PROXY_UNIT]);
    } catch (error) {
      return { reason: "proxy-failed", lines: [`The proxy couldn't be started (${message(error)}).`] };
    }
  }
  for (let waited = 0; waited < (d.waitSeconds ?? 15); waited++) {
    if ((await d.portless.inspect()).proxy === "running") return null;
    await sleep(1000);
  }
  return { reason: "proxy-failed", lines: ["The proxy was started, but it doesn't answer."] };
}

async function hasSystemdUser(d: SetupDeps, tool: (name: string) => string): Promise<boolean> {
  try {
    await d.exec(tool("systemctl"), ["--user", "show-environment"], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

// ---------- taking it away ----------

export type RemoveResult = { removed: string[]; kept: string[]; lines: string[] };

/**
 * Removes the routes Kinbot added, and nothing else: a name that isn't in `address.json`, or that now goes to another port, is
 * someone else's and stays. The proxy is shared, so it keeps running; what this says to the person is how to stop it if they wish.
 */
export async function removeAddress({
  kinbotHome,
  portless,
}: {
  kinbotHome: string;
  portless: Portless;
}): Promise<RemoveResult> {
  const record = readRecord(kinbotHome);
  const lines: string[] = [];
  if (!record) return { removed: [], kept: [], lines: [`${PRODUCT_NAME} had no name of its own set up.`] };
  const state = await portless.inspect();
  const removed: string[] = [];
  const kept: string[] = [];
  for (const route of record.routes) {
    const host = hostnameOf(route.name);
    const live = state.routes.find((r) => r.hostname === host);
    if (!live) {
      removed.push(host);
    } else if (live.port !== route.port || live.pid > 0) {
      kept.push(host);
      lines.push(`${host} goes somewhere else now, so it was left alone.`);
    } else {
      try {
        await portless.unalias(route.name);
        removed.push(host);
      } catch (error) {
        kept.push(host);
        lines.push(`${host} couldn't be removed (${message(error)}).`);
      }
    }
  }
  if (!kept.length) rmSync(recordFile(kinbotHome), { force: true });
  for (const host of removed) lines.push(`Removed the name ${host}.`);
  if (record.proxy === "installed")
    lines.push(
      `The proxy that serves local names keeps running: other programs may use it. To stop it: systemctl --user disable --now ${PROXY_UNIT} (Linux) or launchctl bootout gui/$(id -u)/${MAC_AGENT_LABEL} (Mac).`,
    );
  return { removed, kept, lines };
}

// ---------- what the Health page and `kinbot doctor` say ----------

export type AddressReport = {
  /** A name was set up here (or PORTLESS_URL is set). */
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

export async function addressReport({
  kinbotHome,
  port,
  portless,
  env = process.env,
}: {
  kinbotHome: string;
  port: number;
  portless: Portless | null;
  env?: NodeJS.ProcessEnv;
}): Promise<AddressReport> {
  const record = readRecord(kinbotHome);
  const url = record?.url ?? (env.PORTLESS_URL?.trim() || null);
  const base = { fallback: fallbackUrl(port), url, routes: [] as string[] };
  if (!record && !env.PORTLESS_URL)
    return { ...base, configured: false, proxy: "unknown", route: "unknown", trusted: null, ready: false };
  if (!portless) return { ...base, configured: true, proxy: "unknown", route: "unknown", trusted: null, ready: false };
  const state = await portless.inspect();
  // A profile's gateway has no record of its own: its name is the host of its PORTLESS_URL, minus the proxy's `.localhost`.
  const own = nameOf(env.PORTLESS_URL);
  const mine = (record?.routes ?? (own ? [{ name: own, port }] : [])).map((r) => ({ ...r, host: hostnameOf(r.name) }));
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

/** `work.kinbot` out of `https://work.kinbot.localhost`; null for anything that isn't a name under `.localhost`. */
function nameOf(value: string | undefined): string | null {
  try {
    const host = new URL(String(value)).hostname;
    return host.endsWith(".localhost") ? host.slice(0, -".localhost".length) : null;
  } catch {
    return null;
  }
}

/**
 * Whether the gateway answers through the name: `curl` checks the certificate against the system's trusted ones, as a browser
 * would. null when there is no curl to ask (the person is not told "no" for a missing tool).
 */
export function probeWithCurl(url: string, curl = "curl"): Promise<boolean | null> {
  return new Promise((resolve) => {
    try {
      execFileSync(curl, ["-fsS", "--max-time", "5", "-o", "/dev/null", `${url}/api/health`], {
        stdio: "ignore",
        timeout: 8000,
      });
      resolve(true);
    } catch (error) {
      resolve((error as NodeJS.ErrnoException)?.code === "ENOENT" ? null : false);
    }
  });
}
