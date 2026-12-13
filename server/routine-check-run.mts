// (#296) Runs a routine's check: the small script its bot wrote that says whether there is anything new before the routine
// spends a model run. It runs inside the bot's isolation, never wider: on Linux a bubblewrap sandbox of the bot's own, shaped
// like the git helper's (`git-sandbox.mts`): an empty root with `/usr` read-only, what DNS and TLS need from `/etc`, a private
// `/tmp`, and the bot's folder the one thing writable, bound from a handle opened without following a link. Unlike the git
// helper it keeps the network: a check reads a feed or an inbox, as the bot itself does. On macOS the same shape is a
// `sandbox-exec` profile (`macHelperProfile` with the network on). With bots not isolated a bot already runs as the owner, so
// without a sandbox the script runs as a plain child in the bot's folder; with them isolated and no sandbox, it doesn't run.
//
// What the script says: its last line of output is JSON, `{"new": true, "summary": "3 new emails"}` or `{"new": false}`.
// Anything else (no JSON, a non-zero exit, past the time limit) is a check that failed, and the routine runs anyway.
import { spawn } from "node:child_process";
import { closeSync, constants, mkdtempSync, openSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { bindsFromHandle, systemFolders } from "./git-sandbox.mts";
import { macHelperProfile } from "./isolation-macos.mts";

export type CheckOutcome = "new" | "nothing-new" | "failed";
export type CheckResult = { outcome: CheckOutcome; summary?: string; error?: string };

/** The longest a check may take: it runs a minute and a half before its routine, which must still be held in time. */
export const CHECK_TIMEOUT_MS = 45_000;
/** How much of a summary is kept: one line in the history. */
const SUMMARY_MAX = 120;
/** What `/etc` gives a check: names, certificates, the zone. Each is bound only when it is there. */
const ETC = [
  "/etc/resolv.conf",
  "/etc/hosts",
  "/etc/nsswitch.conf",
  "/etc/host.conf",
  "/etc/gai.conf",
  "/etc/ssl",
  "/etc/pki",
  "/etc/ca-certificates",
  "/etc/crypto-policies",
  "/etc/alternatives",
  "/etc/localtime",
  "/etc/passwd",
  "/etc/group",
];

/** The bubblewrap command for one check. fd 3 is the bot's folder, bound writable at `botDir` and the working folder. */
export function checkSandboxArgs({ botDir, script }: { botDir: string; script: string }): string[] {
  return [
    "--die-with-parent",
    "--new-session",
    "--unshare-all",
    "--share-net",
    "--ro-bind",
    "/usr",
    "/usr",
    ...systemFolders(),
    ...ETC.flatMap((at) => ["--ro-bind-try", at, at]),
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--bind-fd",
    "3",
    botDir,
    "--chdir",
    botDir,
    "--",
    "/bin/sh",
    "-c",
    script,
  ];
}

/** What a script's output says: its last line, read as the contract asks. */
export function readCheckOutput(out: string, code: number | null): CheckResult {
  const last =
    out
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1) ?? "";
  if (code !== 0) return { outcome: "failed", error: code === null ? "stopped" : `exit ${code}` };
  let parsed: unknown;
  try {
    parsed = JSON.parse(last);
  } catch {
    return { outcome: "failed", error: "no answer" };
  }
  if (!parsed || typeof parsed !== "object" || typeof (parsed as { new?: unknown }).new !== "boolean")
    return { outcome: "failed", error: "no answer" };
  const raw = (parsed as { summary?: unknown }).summary;
  const summary =
    typeof raw === "string" && raw.trim()
      ? raw
          .replace(/\s+/gu, " ")
          .trim()
          .slice(0, SUMMARY_MAX)
      : undefined;
  return { outcome: (parsed as { new: boolean }).new ? "new" : "nothing-new", ...(summary ? { summary } : {}) };
}

export type CheckSandbox = {
  /** Read on every run: isolation can be turned on and off while the gateway runs. */
  isolated: () => boolean;
  /** `bwrap`, or `sandbox-exec` on macOS (`helperSandbox`), or null. */
  sandbox: () => string | null;
  platform?: NodeJS.Platform;
};

/** Runs one check in the bot's folder and says what it found. Never throws: a check that can't run has failed. */
export async function runCheck({
  script,
  botDir,
  env = {},
  sandbox,
  timeoutMs = CHECK_TIMEOUT_MS,
}: {
  script: string;
  botDir: string;
  /** What the script may read about its routine (`KINBOT_SINCE`, `KINBOT_ROUTINE`). */
  env?: Record<string, string>;
  sandbox: CheckSandbox;
  timeoutMs?: number;
}): Promise<CheckResult> {
  const binary = sandbox.sandbox();
  const mac = (sandbox.platform ?? process.platform) === "darwin";
  let dir: string;
  let fd: number | null = null;
  try {
    const resolved = path.resolve(botDir);
    dir = path.join(realpathSync(path.dirname(resolved)), path.basename(resolved));
    // O_NOFOLLOW: a bot that made its own folder a link gets nothing run.
    fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    return { outcome: "failed", error: "no folder" };
  }
  let command: string;
  let args: string[];
  let tmp: string | null = null;
  if (binary && mac) {
    tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "kinbot-check-")));
    command = binary;
    args = ["-p", macHelperProfile({ botDir: dir, reads: [], tmp, network: true }), "/bin/sh", "-c", script];
  } else if (binary && bindsFromHandle(binary)) {
    command = binary;
    args = checkSandboxArgs({ botDir: dir, script });
  } else if (!sandbox.isolated()) {
    command = "/bin/sh";
    args = ["-c", script];
  } else {
    closeSync(fd);
    return { outcome: "failed", error: "no sandbox" };
  }
  const done = () => tmp && rmSync(tmp, { recursive: true, force: true });
  return await new Promise<CheckResult>((resolve) => {
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, args, {
        cwd: dir,
        stdio: ["ignore", "pipe", "pipe", ...(command === binary && !mac ? [fd!] : [])],
        env: {
          PATH: "/usr/local/bin:/usr/bin:/bin",
          HOME: tmp ?? "/tmp",
          TMPDIR: tmp ?? "/tmp",
          LANG: "C.UTF-8",
          ...env,
        },
      });
    } catch (error) {
      closeSync(fd!);
      done();
      return resolve({ outcome: "failed", error: (error as Error).message });
    }
    closeSync(fd!);
    let out = "";
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => (out = (out + chunk).slice(-64_000)));
    child.stderr!.resume();
    child.on("error", (error) => {
      clearTimeout(timer);
      done();
      resolve({ outcome: "failed", error: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done();
      resolve(late ? { outcome: "failed", error: "too slow" } : readCheckOutput(out, code));
    });
  });
}
