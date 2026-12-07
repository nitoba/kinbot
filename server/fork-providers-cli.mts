// fork: the CLIs the gateway runs itself when T3 can't sign in or install a provider (docs/design/ROUND-APP.md, R2).
//   claudeAgent  sign-in `claude auth login` (prints a link, then takes the pasted code on stdin); install: Anthropic's
//                official installer.
//   codex        sign-in `codex login` (a callback on localhost:1455) or `codex login --device-auth` (link + one-time code).
// Only the default instance of a driver (its id is the driver's name) has a CLI path: another instance may use another
// home or config folder, and signing in with the default one would sign in the wrong account.
// This file holds the pieces that don't need T3: the table, the process (its own group, killed as a group, a minimal
// environment) and the reading of what the CLI prints. `fork-providers.mts` runs them.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type CliKind = "login" | "install";
export type CliMethod = "browser" | "device";
export type CliAction = { driver: string; kind: CliKind; method?: CliMethod };

export type CliExit = { code: number | null; signal: NodeJS.Signals | null; error: Error | null };
export type CliProcess = {
  /** Called with each piece of text the CLI prints, on stdout or stderr. */
  onOutput(listener: (text: string) => void): void;
  /** Writes to the CLI's stdin. */
  write(text: string): void;
  /** Stops the whole process group: SIGTERM now, SIGKILL after the grace period. Resolves when it is gone. */
  kill(): Promise<void>;
  exited: Promise<CliExit>;
};

/** A CLI this machine can't start: `unavailable` for a provider without one, `not-installed` for a missing program. */
export class CliUnavailable extends Error {
  declare code: "unavailable" | "not-installed";
  constructor(code: "unavailable" | "not-installed", message: string) {
    super(message);
    this.name = "CliUnavailable";
    this.code = code;
  }
}

type CliSpec = {
  bin: string;
  login?: { args: string[]; device?: string[]; acceptsCode: boolean };
  /** Run through bash: the installer is a script piped from the vendor's own host. */
  install?: { script: string };
};

/** The one table of what the gateway can run. The installer's URL is fixed here and never comes from a request. */
export const CLI_SPECS: Record<string, CliSpec> = {
  claudeAgent: {
    bin: "claude",
    login: { args: ["auth", "login"], acceptsCode: true },
    install: { script: "set -o pipefail; curl -fsSL https://claude.ai/install.sh | bash" },
  },
  codex: { bin: "codex", login: { args: ["login"], device: ["login", "--device-auth"], acceptsCode: false } },
};

/** Whether the gateway can run `kind` for the instance. Only a driver's default instance qualifies. */
export const cliCan = (instanceId: string, driver: string, kind: CliKind) =>
  instanceId === driver && Boolean(CLI_SPECS[driver]?.[kind === "login" ? "login" : "install"]);

/** Whether a login for this driver takes a code pasted on stdin (Claude's does; Codex's comes back by itself). */
export const cliAcceptsCode = (driver: string) => CLI_SPECS[driver]?.login?.acceptsCode === true;

/** Where a program may be when it isn't on the gateway's PATH (a service starts with a short one). */
export const usualDirs = (home: string) => [
  path.join(home, ".local", "bin"),
  path.join(home, ".bun", "bin"),
  "/usr/local/bin",
  "/usr/bin",
];

export function findBinary(
  name: string,
  { searchPath, extraDirs }: { searchPath: string; extraDirs: string[] },
): string | null {
  const dirs = [...searchPath.split(path.delimiter), ...extraDirs];
  for (const dir of dirs) {
    const candidate = dir && path.isAbsolute(dir) ? path.join(dir, name) : null;
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

// What a login or an installer may see: never the gateway's tokens or password. No browser is opened from here (the
// app shows the link), and no colour codes are printed.
const ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
];
export function cliEnv(source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_KEYS) if (source[key] !== undefined) env[key] = source[key]!;
  return { ...env, TERM: "dumb", NO_COLOR: "1", BROWSER: "true" };
}

export function spawnProcess({
  command,
  args,
  env,
  cwd,
  killGraceMs = 3000,
}: {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  killGraceMs?: number;
}): CliProcess {
  // Its own group, so the stop reaches the helpers a CLI starts (a callback server, curl, bash), not only the CLI.
  const child = spawn(command, args, {
    cwd,
    env,
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const listeners: ((text: string) => void)[] = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (text: string) => listeners.forEach((listener) => listener(text)));
  }
  child.stdin.on("error", () => {}); // a write after the CLI left is nothing to report
  const signal = (name: NodeJS.Signals) => {
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, name);
      else child.kill(name);
    } catch {
      // already gone
    }
  };
  let ended = false;
  const exited = new Promise<CliExit>((resolve) => {
    child.once("error", (error) => resolve({ code: null, signal: null, error }));
    // `close` waits for every helper that still holds the CLI's output, so `exit` ends the wait after a moment for the
    // last of the output; what the CLI left running in its group goes with it.
    child.once("exit", (code, name) => {
      signal("SIGTERM");
      setTimeout(() => resolve({ code, signal: name, error: null }), 200);
    });
    child.once("close", (code, name) => resolve({ code, signal: name, error: null }));
  });
  void exited.then(() => {
    ended = true;
  });
  const settled = (ms: number) =>
    new Promise<CliExit | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), ms);
      void exited.then((exit) => {
        clearTimeout(timer);
        resolve(exit);
      });
    });
  return {
    onOutput: (listener) => void listeners.push(listener),
    write: (text) => void child.stdin.write(text),
    async kill() {
      if (ended) return;
      signal("SIGTERM");
      if (await settled(killGraceMs)) return;
      signal("SIGKILL");
      await settled(1000);
    },
    exited,
  };
}

/**
 * Starts the CLI for an action, or throws `CliUnavailable`. `spawn` is the seam the tests use.
 */
export function startCli(
  action: CliAction,
  {
    home,
    searchPath = process.env.PATH ?? "",
    extraDirs = usualDirs(home),
    env = cliEnv(),
    spawn: run = spawnProcess,
  }: {
    home: string;
    searchPath?: string;
    extraDirs?: string[];
    env?: Record<string, string>;
    spawn?: typeof spawnProcess;
  },
): CliProcess {
  const spec = CLI_SPECS[action.driver];
  const where = { searchPath, extraDirs };
  const needs = (name: string) => {
    const found = findBinary(name, where);
    if (!found) throw new CliUnavailable("not-installed", `${name} isn't installed on this machine.`);
    return found;
  };
  // Run from the home folder: a login never needs a project, and none of the gateway's folders belong to it.
  const base = { env: { ...env, PATH: [searchPath, ...extraDirs].filter(Boolean).join(path.delimiter) }, cwd: home };
  if (action.kind === "install") {
    if (!spec?.install) throw new CliUnavailable("unavailable", "This provider has no installer here.");
    needs("curl");
    return run({ ...base, command: needs("bash"), args: ["-c", spec.install.script] });
  }
  if (!spec?.login) throw new CliUnavailable("unavailable", "This provider has no sign-in here.");
  const args = action.method === "device" && spec.login.device ? spec.login.device : spec.login.args;
  return run({ ...base, command: needs(spec.bin), args });
}

// Built from the escape character's code, so the pattern holds no control character of its own.
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}\\][^${BEL}]*${BEL}`, "g");
export const stripAnsi = (text: string) => text.replaceAll(ANSI, "").replaceAll("\r", "");

/** What a CLI printed that the user needs to see. */
export type SignInHint = { url: string; userCode: string | null };

/**
 * The link (and, for a device login, the one-time code) in a login's output, or null while it isn't all there yet. A URL is
 * taken once something follows it, so a link split across two reads is never cut short; `final` lifts that once the
 * process has ended.
 */
export function parseSignIn(
  output: string,
  { device = false, final = false }: { device?: boolean; final?: boolean } = {},
): SignInHint | null {
  const text = stripAnsi(output);
  for (const match of text.matchAll(/https:\/\/[^\s"'<>]+/g)) {
    if (!final && match.index + match[0].length >= text.length) continue;
    const url = match[0].replace(/[.,;:)\]]+$/, "");
    const userCode = /one-time code[\s\S]*?\b([A-Z0-9]{4,5}-[A-Z0-9]{4,6})\b/.exec(text)?.[1] ?? null;
    if (device && !userCode) return null;
    return { url, userCode: device ? userCode : null };
  }
  return null;
}

/** A short, link-free line saying why a CLI stopped: its last line of output, never a URL (its `state` is a secret). */
export function summarizeOutput(output: string, fallback: string): string {
  // The prompt has no newline, so what comes after the pasted code continues its line.
  const lines = stripAnsi(output)
    .replaceAll(/paste code here[^>\n]*>/gi, "")
    .split("\n")
    .map((line) => line.replaceAll(/https?:\/\/\S+/g, "").trim())
    .filter(Boolean);
  return (lines.at(-1) ?? fallback).slice(0, 200);
}
