// The CLIs the gateway runs itself when T3 can't sign in or install a provider (docs/design/ROUND-APP.md, R2).
//   claudeAgent  sign-in `claude auth login` (prints a link, then takes the pasted code on stdin); install: Anthropic's
//                official installer.
//   codex        sign-in `codex login` (a callback on localhost:1455) or `codex login --device-auth` (link + one-time code).
// Only the default instance of a driver (its id is the driver's name) has a CLI path: another instance may use another
// home or config folder, and signing in with the default one would sign in the wrong account.
// This file holds the pieces that don't need T3: the table, the process (its own group, killed as a group, a minimal
// environment) and the reading of what the CLI prints. `providers.mts` runs them.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { botsIsolated, findBinary, mayRun, startable } from "./binaries.mts";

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
export const usualDirs = (home: string, platform: NodeJS.Platform = process.platform) => [
  path.join(home, ".local", "bin"),
  path.join(home, ".bun", "bin"),
  ...(platform === "darwin" ? ["/opt/homebrew/bin"] : []), // Homebrew on Apple Silicon
  "/usr/local/bin",
  "/usr/bin",
];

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
  // Windows' own: the home, the apps' data and the temp folder, and what starting a program there needs.
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "SystemRoot",
  "PATHEXT",
  "ComSpec",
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

/** What a registry file holds for each flow that is running: its group leader and what it was started as. */
type Flow = { pid: number; command: string };

/** Whether `pid` is still the leader of its group, running `command`, read from `/proc` (Linux). */
const leaderViaProc = ({ pid, command }: Flow) => {
  try {
    const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    // `/proc/<pid>/stat` is "pid (comm) state ppid pgrp ...": the fields after the last ")" start at the state.
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return argv.includes(command) && Number(fields[2]) === pid;
  } catch {
    return false;
  }
};

/**
 * The same question for a system without `/proc` (macOS): `ps -o pgid=,command= -p <pid>` prints the group and the
 * command line of one process, and nothing (an error) when there is none. The command is looked for as a whole word of
 * that line, so a program with the same start (`claude` and `claude-code`) is another program. `/bin/ps` is where both
 * macOS and Linux have it, and not a name a bot's own folder on PATH could take over.
 */
const leaderViaPs = ({ pid, command }: Flow) => {
  try {
    const line = execFileSync("/bin/ps", ["-o", "pgid=,command=", "-p", String(pid)], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const match = /^\s*(\d+)\s+(.*)$/m.exec(line);
    return match !== null && Number(match[1]) === pid && ` ${match[2]} `.includes(` ${command} `);
  } catch {
    return false;
  }
};

/** Whether `/proc` can answer (Linux); elsewhere `ps` does. Never throws: Node's permission model refuses even the look. */
const hasProc = () => {
  try {
    return existsSync("/proc/self/stat");
  } catch {
    return false;
  }
};

/**
 * The flows the gateway has running, in a file. A group the gateway started outlives it when it is SIGKILLed or crashes,
 * so the next start stops what is left (`sweep`). Only when the pid is still that group's leader running that program
 * (read from `/proc`, or from `ps` where there is none): a pid that was reused since is never touched.
 * `procfs: false` makes it ask `ps` even where `/proc` exists (the test of the macOS path, on Linux).
 */
export function flowRegistry(file: string, { procfs = hasProc() }: { procfs?: boolean } = {}) {
  const leaderOf = procfs ? leaderViaProc : leaderViaPs;
  const read = (): Flow[] => {
    try {
      const flows = JSON.parse(readFileSync(file, "utf8"));
      return Array.isArray(flows)
        ? flows.filter((flow) => Number.isInteger(flow?.pid) && flow.pid > 1 && typeof flow.command === "string")
        : [];
    } catch {
      return [];
    }
  };
  const write = (flows: Flow[]) => {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(flows), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {
      // the registry is a safety net: a flow must not fail for want of it
    }
  };
  return {
    add: (flow: Flow) => write([...read().filter((entry) => entry.pid !== flow.pid), flow]),
    remove: (pid: number) => write(read().filter((entry) => entry.pid !== pid)),
    /** Stops every group left in the file and empties it. Resolves with how many it stopped. */
    async sweep(): Promise<number> {
      const left = read();
      write([]);
      let stopped = 0;
      for (const flow of left) {
        if (!leaderOf(flow)) continue;
        try {
          process.kill(-flow.pid, "SIGKILL");
          stopped++;
        } catch {
          // already gone
        }
      }
      return stopped;
    },
  };
}
export type FlowRegistry = ReturnType<typeof flowRegistry>;

export function spawnProcess({
  command,
  args,
  env,
  cwd,
  killGraceMs = 3000,
  registry,
}: {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  killGraceMs?: number;
  /** Where the group is written down while it runs, for a gateway that dies before it can stop it. */
  registry?: FlowRegistry;
}): CliProcess {
  const windows = process.platform === "win32";
  const { windowsVerbatimArguments, ...start } = startable(command, args);
  // Its own group, so the stop reaches the helpers a CLI starts (a callback server, curl, bash), not only the CLI.
  const child = spawn(start.command, start.args, {
    cwd,
    env,
    detached: !windows,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    windowsVerbatimArguments,
  });
  if (registry && child.pid && process.platform !== "win32") registry.add({ pid: child.pid, command });
  const listeners: ((text: string) => void)[] = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (text: string) => listeners.forEach((listener) => listener(text)));
  }
  child.stdin.on("error", () => {}); // a write after the CLI left is nothing to report
  const signal = (name: NodeJS.Signals) => {
    try {
      if (!windows && child.pid) process.kill(-child.pid, name);
      // Windows has no groups: the CLI's tree is ended while the CLI, its root, is still there.
      else if (windows && child.pid && child.exitCode === null && child.signalCode === null)
        spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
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
    // What the CLI left running where nothing can end it (Windows has no groups; a helper can leave its own) still holds the other
    // end of these: nobody reads them any more, and open they keep this process from ending.
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    if (registry && child.pid) registry.remove(child.pid);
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
      if (!ended) {
        signal("SIGTERM");
        if (!(await settled(killGraceMs))) {
          signal("SIGKILL");
          await settled(1000);
        }
      }
      // The CLI can be gone while a helper of its group still dies: answer once the whole group is.
      if (!(await groupGone(child.pid, killGraceMs))) {
        signal("SIGKILL");
        await groupGone(child.pid, 1000);
      }
    },
    exited,
  };
}

/** Waits until no process of `pid`'s group is left (POSIX), up to `ms`. True when it is gone. */
async function groupGone(pid: number | undefined, ms: number): Promise<boolean> {
  if (!pid || process.platform === "win32") return true;
  const until = Date.now() + ms;
  for (;;) {
    try {
      process.kill(-pid, 0);
    } catch {
      return true;
    }
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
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
    registry,
  }: {
    home: string;
    searchPath?: string;
    extraDirs?: string[];
    env?: Record<string, string>;
    spawn?: typeof spawnProcess;
    registry?: FlowRegistry;
  },
): CliProcess {
  const spec = CLI_SPECS[action.driver];
  // The gateway's own lookup (`binaries.mts`): while bots are isolated it only answers with a program no bot can
  // change. `~/.local/bin` and `~/.bun/bin` are folders a bot writes into, so a `claude` or `bash` planted there would
  // otherwise run as the owner, outside the sandbox, on the next "Sign in".
  const found: string[] = [];
  const needs = (name: string) => {
    const file = findBinary(name, { pathEnv: searchPath, also: extraDirs });
    if (!file) {
      throw new CliUnavailable(
        "not-installed",
        botsIsolated()
          ? `${name} isn't installed where a bot can't change it, and bots are isolated: install it with the system's package manager.`
          : `${name} isn't installed on this machine.`,
      );
    }
    found.push(path.dirname(file));
    return file;
  };
  // What the program (or the installer's script) starts by name comes from folders that are safe to run from: the
  // ones of what was just found and the system's. Not the folders a bot can write into.
  const pathFor = () =>
    botsIsolated()
      ? [...new Set([...found, ...["/usr/local/bin", "/usr/bin", "/bin"].filter(mayRun)])].join(path.delimiter)
      : [searchPath, ...extraDirs].filter(Boolean).join(path.delimiter);
  // Run from the home folder: a login never needs a project, and none of the gateway's folders belong to it.
  const start = (command: string, args: string[]) =>
    run({ command, args, env: { ...env, PATH: pathFor() }, cwd: home, registry });
  if (action.kind === "install") {
    if (!spec?.install) throw new CliUnavailable("unavailable", "This provider has no installer here.");
    needs("curl");
    return start(needs("bash"), ["-c", spec.install.script]);
  }
  if (!spec?.login) throw new CliUnavailable("unavailable", "This provider has no sign-in here.");
  const args = action.method === "device" && spec.login.device ? spec.login.device : spec.login.args;
  return start(needs(spec.bin), args);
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
