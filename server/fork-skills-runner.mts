// fork (#120): starts the skills worker (fork-skills-worker.mts) as a process of its own with a clean environment, and
// speaks its JSON-lines protocol. The gateway never calls the `skills` package in its own process: that package reads
// `process.env`, and tries the owner's `gh` and GITHUB_TOKEN to clone, and the owner's credentials are not the store's to use.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeArgs, currentRuntime } from "./fork-runtime.mts";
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
const PASS_THROUGH = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SYSTEMROOT",
  "COMSPEC",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TERM",
];
/** Overrides for a mirror of GitHub and of skills.sh, used by Kinbot's fixtures and tests only. */
const MIRROR = ["KINBOT_SKILLS_GIT_BASE", "SKILLS_API_URL", "SKILLS_DOWNLOAD_URL"];

/**
 * The worker's environment: a HOME of its own under THREEBOT_HOME, so `~/.config/gh`, `~/.gitconfig` and the owner's
 * `~/.claude` and `~/.agents` aren't there; no GITHUB_TOKEN or GH_TOKEN; git neither prompts nor reads a system config;
 * and no telemetry.
 */
export function workerEnv(home: string, from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASS_THROUGH) if (from[name]) env[name] = from[name]!;
  for (const name of MIRROR) if (from[name]) env[name] = from[name]!;
  Object.assign(env, {
    HOME: home,
    USERPROFILE: home,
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
  const home = path.join(dataRoot, "skills-cache", "home");
  return {
    call(request, { signal, onEvent, timeoutMs = 180_000 } = {}) {
      mkdirSync(home, { recursive: true });
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(Object.assign(new Error("Cancelled."), { code: "CANCELLED" }));
        const child = spawn(runtime, [...runtimeFlags, workerFile], {
          cwd: home,
          env: workerEnv(home, env),
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
        let settled = false;
        let buffer = "";
        let stderr = "";
        const finish = (error: unknown, value?: unknown) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          if (!child.killed && child.exitCode === null) child.kill();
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
    },
  };
}
