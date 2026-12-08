// fork (#120): starts the skills worker (fork-skills-worker.mts) as a process of its own with a clean environment, and
// speaks its JSON-lines protocol. The gateway never calls the `skills` package in its own process: that package reads
// `process.env`, and tries the owner's `gh` and GITHUB_TOKEN to clone, and the owner's credentials are not the store's to use.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeArgs, currentRuntime } from "./fork-runtime.mts";
import { fixtureEnv } from "./fork-skills-source.mts";
import type { WorkerEvent, WorkerRequest } from "./fork-skills-worker.mts";

export type SkillsEvent = Exclude<WorkerEvent, { type: "result" | "error" }>;

export type SkillsRunner = {
  /** One request to a worker. Rejects with `{ code, message }` (and `status`) when it fails; events arrive as they happen. */
  call<T = unknown>(
    request: WorkerRequest,
    options?: { signal?: AbortSignal; onEvent?: (event: SkillsEvent) => void; timeoutMs?: number },
  ): Promise<T>;
};

/** The variables the worker may see, whatever the gateway has. Nothing here is a credential. */
const PASS_THROUGH = ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "COMSPEC", "LANG", "LC_ALL", "TERM"];
/** Overrides for a mirror of GitHub and of skills.sh: the fixture's and the tests' only (see `fixtureEnv`). */
const MIRROR = ["KINBOT_SKILLS_GIT_BASE", "SKILLS_API_URL", "SKILLS_DOWNLOAD_URL"];

/**
 * The worker's environment: a HOME of its own under THREEBOT_HOME, so `~/.config/gh`, `~/.gitconfig` and the owner's
 * `~/.claude` and `~/.agents` aren't there; no GITHUB_TOKEN or GH_TOKEN; git neither prompts nor reads a system config;
 * and no telemetry. `binDir`, when given, is the whole PATH: a folder that holds only `git`, so the package's attempt to
 * use the owner's `gh` finds nothing. Its temp folder (where the package clones) is `tmp`, never the shared `/tmp`: a bot runs
 * as the same user and could rewrite a clone there between the checks and the copy (round-2 review, H-A).
 */
export function workerEnv(
  home: string,
  from: NodeJS.ProcessEnv = process.env,
  binDir?: string,
  tmp: string = path.join(path.dirname(home), "tmp"),
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASS_THROUGH) if (from[name]) env[name] = from[name]!;
  for (const name of MIRROR) {
    const value = fixtureEnv(from, name);
    if (value) env[name] = value;
  }
  if (binDir) env.PATH = binDir;
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    DISABLE_TELEMETRY: "1",
    DO_NOT_TRACK: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GCM_INTERACTIVE: "never",
  });
  return env;
}

/** The first `git` on a PATH, or null. */
function findGit(pathEnv: string | undefined): string | null {
  for (const dir of (pathEnv ?? "").split(path.delimiter)) {
    for (const name of process.platform === "win32" ? ["git.exe", "git"] : ["git"]) {
      const candidate = path.join(dir, name);
      if (dir && existsSync(candidate)) return candidate;
    }
  }
  return null;
}

/** A folder of Kinbot's own with a link to `git` and nothing else, used as the worker's PATH. Null where links aren't made (Windows) or git isn't found. */
export function gitOnlyBin(cache: string, pathEnv: string | undefined): string | null {
  if (process.platform === "win32") return null;
  const git = findGit(pathEnv);
  if (!git) return null;
  const bin = path.join(cache, "bin");
  mkdirSync(bin, { recursive: true });
  const link = path.join(bin, "git");
  try {
    unlinkSync(link);
  } catch {
    // Not there yet.
  }
  symlinkSync(git, link);
  return bin;
}

/** Bun reads `bunfig.toml` from the folder it starts in, and runs what its `preload` names: the worker is started with an empty one of Kinbot's own. */
export function emptyBunfig(cache: string): string {
  const file = path.join(cache, "bunfig.empty.toml");
  if (!existsSync(file) || readFileSync(file, "utf8") !== "") writeFileSync(file, "");
  return file;
}

/** How many workers run at once, and how many may wait: a searching tab or a loop can't start a process per keystroke. */
export const MAX_WORKERS = 4;
export const MAX_WAITING = 24;

export function createSkillsRunner({
  dataRoot,
  workerFile = fileURLToPath(new URL("./fork-skills-worker.mts", import.meta.url)),
  runtime = process.execPath,
  runtimeFlags = runtimeArgs(currentRuntime()),
  env = process.env,
}: {
  dataRoot: string;
  workerFile?: string;
  runtime?: string;
  runtimeFlags?: string[];
  env?: NodeJS.ProcessEnv;
}): SkillsRunner {
  const cache = path.join(dataRoot, "skills-cache");
  const home = path.join(cache, "home");
  // The worker's temp folder: inside `skills-cache`, which isolated bots see read-only (fork-isolation.mts), so no bot can
  // touch a clone while the package checks and copies it.
  const tmp = path.join(cache, "tmp");
  let running = 0;
  const waiting: (() => void)[] = [];
  const slot = (): Promise<void> => {
    if (running < MAX_WORKERS) {
      running++;
      return Promise.resolve();
    }
    if (waiting.length >= MAX_WAITING)
      return Promise.reject(
        Object.assign(new Error("Too many skills requests at once. Try again in a moment."), {
          status: 429,
          code: "busy",
        }),
      );
    return new Promise((resolve) => waiting.push(() => (running++, resolve())));
  };
  const release = () => {
    running--;
    waiting.shift()?.();
  };
  const run: SkillsRunner["call"] = (request, { signal, onEvent, timeoutMs = 180_000 } = {}) => {
    mkdirSync(home, { recursive: true });
    mkdirSync(tmp, { recursive: true, mode: 0o700 });
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(Object.assign(new Error("Cancelled."), { code: "CANCELLED" }));
      const bun = runtimeFlags.includes("--no-env-file");
      const child = spawn(runtime, [...runtimeFlags, ...(bun ? [`--config=${emptyBunfig(cache)}`] : []), workerFile], {
        cwd: home,
        env: workerEnv(home, env, gitOnlyBin(cache, env.PATH ?? env.Path) ?? undefined, tmp),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        // Its own process group, so cancelling takes the git it started with it.
        detached: process.platform !== "win32",
      });
      let settled = false;
      let buffer = "";
      let stderr = "";
      const finish = (error: unknown, value?: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (child.exitCode === null) killTree(child);
        return error ? reject(error) : resolve(value as never);
      };
      const onAbort = () => {
        // Ask the worker to stop between steps; a clone in flight isn't interruptible, so it is killed after a moment.
        child.stdin.write(`${JSON.stringify({ cancel: true })}\n`, () => {});
        setTimeout(() => finish(Object.assign(new Error("Cancelled."), { code: "CANCELLED" })), 1500).unref();
      };
      const timer = setTimeout(
        () => finish(Object.assign(new Error("That took too long."), { code: "TIMEOUT", status: 504 })),
        timeoutMs,
      );
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          let event: WorkerEvent;
          try {
            event = JSON.parse(line);
          } catch {
            continue;
          }
          if (event.type === "result") finish(null, event.value);
          else if (event.type === "error") finish(Object.assign(new Error(event.message), { code: event.code }));
          else onEvent?.(event);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => (stderr = (stderr + chunk).slice(-2000)));
      child.on("error", (error) =>
        finish(
          Object.assign(new Error(`Couldn't start the skills helper: ${error.message}`), {
            code: "SKILLS_WORKER_START",
          }),
        ),
      );
      child.on("close", () =>
        finish(
          Object.assign(new Error(stderr.trim().split("\n").at(-1) || "The skills helper stopped."), {
            code: "SKILLS_WORKER_EXIT",
          }),
        ),
      );
      child.stdin.on("error", () => {});
      child.stdin.write(`${JSON.stringify(request)}\n`);
    });
  };
  return {
    async call(request, options) {
      await slot();
      try {
        return await run(request, options);
      } finally {
        release();
      }
    },
  };
}

/** Stops the worker and whatever it started (the git of a clone): its whole process group where there is one. */
function killTree(child: ChildProcess) {
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
    else child.kill();
  } catch {
    child.kill();
  }
}
