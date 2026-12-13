// (#116) Where the gateway's git runs in a bot's repository while bots are isolated. Checking the `.git` first
// is not enough: a bot that loops link swaps wins the race between the check and git (a `logs/HEAD` link had `update-ref` append to
// one of the owner's files, a `refs/heads` link moved the owner's branch). So the whole operation (every git command, the reads of
// the work tree, the index and ref writes) runs as a helper (`git-sandbox-run.mts`) inside a bubblewrap sandbox of the bot's
// own, as the skills store copies a skill (#128): an empty root with `/usr` read-only, the runtime and the helper's code read-only, a
// private `/tmp`, no network, and the bot's folder the one thing writable, bound from a handle opened without following a link. The
// owner's home isn't there at all, so a link to it points at nothing and the race stops mattering. The checks stay, as a second wall.
// On macOS the helper runs in a `sandbox-exec` profile of the same shape (`macHelperProfile`). With isolation off a bot already runs as
// the owner, unsandboxed: the gateway runs the same code in its own process, and the race is still there (docs/design/ISOLATION.md).
import { spawn, spawnSync } from "node:child_process";
import { closeSync, constants, lstatSync, mkdtempSync, openSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { macHelperProfile } from "./isolation-macos.mts";
import { currentRuntime, runtimeArgs } from "./runtime.mts";
import { UnsafeRepository } from "./safe-git.mts";

/** What the helper runs: a function of `bot-git.mts` by name, on `dir`, with `args`. */
export type BotGitCall = { op: string; dir: string; args: unknown[] };
/** The helper's answer, its last line of output. */
export type BotGitAnswer = { ok: true; value: unknown } | { ok: false; unsafe: boolean; message: string };

type SandboxSettings = {
  /** Read on every call: isolation can be turned on and off while the gateway runs. */
  isolated: () => boolean;
  /** The `bwrap` no bot can change (`findBwrap`), or `sandbox-exec` on macOS (`helperSandbox`), or null. */
  bwrap: () => string | null;
  /** (#78) On macOS the helper runs in a `sandbox-exec` profile (`macHelperProfile`) instead. */
  platform?: NodeJS.Platform;
  runtime?: string;
  runtimeFlags?: string[];
  helper?: string;
  /** The longest one operation may take before it is killed. */
  timeoutMs?: number;
};

let settings: SandboxSettings | null = null;

/** The gateway turns the sandbox on once at start (`null` turns it off: tests, and the helper itself, which never sets it). */
export function useBotGitSandbox(next: SandboxSettings | null) {
  settings = next;
}

/** Whether the next bot git operation runs in the sandbox. */
export const botGitSandboxed = () => Boolean(settings?.isolated());

const checked = new Map<string, boolean>();
/** Whether this `bwrap` can bind a folder from an open handle (`--bind-fd`, bubblewrap 0.8+). */
export function bindsFromHandle(bwrap: string): boolean {
  if (!checked.has(bwrap)) {
    const help = spawnSync(bwrap, ["--help"], { encoding: "utf8", timeout: 5000 });
    checked.set(bwrap, `${help.stdout ?? ""}${help.stderr ?? ""}`.includes("--bind-fd"));
  }
  return checked.get(bwrap)!;
}

/** `/bin`, `/lib`, `/lib64`, `/sbin` as the host has them: a link into `/usr` (Fedora, Debian, Arch) or a folder of their own. */
export function systemFolders(): string[] {
  const args: string[] = [];
  for (const name of ["bin", "sbin", "lib", "lib32", "lib64"]) {
    const at = `/${name}`;
    const stat = (() => {
      try {
        return lstatSync(at);
      } catch {
        return null;
      }
    })();
    if (stat?.isSymbolicLink()) args.push("--symlink", readlinkSync(at), at);
    else if (stat?.isDirectory()) args.push("--ro-bind", at, at);
  }
  return args;
}

/**
 * The bubblewrap command for one helper run. fd 3 is the bot's folder (opened by the caller), bound writable at `botDir`. Nothing
 * else of the host is there but `/usr` (and `/bin`, `/lib`... as the host links them) and `binds`, read-only: the root is an empty
 * tmpfs, `/tmp` a private one, and there is no network.
 */
export function gitSandboxArgs({
  botDir,
  binds,
  runtime,
  runtimeFlags,
  helper,
}: {
  botDir: string;
  binds: string[];
  runtime: string;
  runtimeFlags: string[];
  helper: string;
}): string[] {
  return [
    "--die-with-parent",
    "--new-session",
    "--unshare-all",
    "--ro-bind",
    "/usr",
    "/usr",
    ...systemFolders(),
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    ...[...new Set(binds)].flatMap((dir) => ["--ro-bind", dir, dir]),
    "--bind-fd",
    "3",
    botDir,
    "--chdir",
    "/",
    "--",
    runtime,
    ...runtimeFlags,
    helper,
  ];
}

const refuse = (message: string, cause?: unknown) => new UnsafeRepository(message, { cause });

/** The bot's folder by its real path, the last part never a link: the one a handle opened with O_NOFOLLOW names. */
function realBotFolder(dir: string): string {
  const resolved = path.resolve(dir);
  return path.join(realpathSync(path.dirname(resolved)), path.basename(resolved));
}

/** Runs `call` in the sandbox and gives back what the helper's function returned, or throws what it threw. */
export async function runInGitSandbox<T>(call: BotGitCall): Promise<T> {
  const current = settings;
  if (!current) throw new Error("The git sandbox isn't set up.");
  const binary = current.bwrap();
  if (!binary) throw refuse("Bots are isolated but bubblewrap isn't there, so Kinbot ran no git in the bot's folder.");
  const mac = (current.platform ?? process.platform) === "darwin";
  if (!mac && !bindsFromHandle(binary))
    throw refuse(
      "This bubblewrap is too old to run git in a bot's folder safely (it needs --bind-fd, version 0.8 or later).",
    );
  const helper = realpathSync(current.helper ?? fileURLToPath(new URL("./git-sandbox-run.mts", import.meta.url)));
  const runtime = realpathSync(current.runtime ?? process.execPath);
  const runtimeFlags = current.runtimeFlags ?? runtimeArgs(currentRuntime());
  let botDir: string;
  let fd: number;
  try {
    botDir = realBotFolder(call.dir);
    // O_NOFOLLOW: a bot that made its own folder a link gets nothing; the mount is this very folder, whatever is renamed later.
    fd = openSync(botDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new Error(`${call.dir} isn't there`, { cause: error });
    throw refuse(`${call.dir} is a link or not a folder, so Kinbot ran no git in it.`, error);
  }
  // The helper's code: its folder and `shared/` beside it (the product name), nothing else of the install.
  const code = path.dirname(helper);
  const binds = [runtime, code, path.join(path.dirname(code), "shared")];
  // macOS: a temp folder of its own (the user's is shared with the gateway, T3 and the owner's sessions), the profile, and the real path.
  let tmp: string | null = null;
  try {
    if (mac) tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "kinbot-git-")));
  } catch (error) {
    closeSync(fd);
    throw refuse(`Couldn't make a temp folder for the git sandbox: ${(error as Error).message}`);
  }
  const args = tmp
    ? [
        "-p",
        macHelperProfile({ botDir, reads: [path.dirname(runtime), ...binds], tmp }),
        runtime,
        ...runtimeFlags,
        helper,
      ]
    : gitSandboxArgs({ botDir, binds, runtime, runtimeFlags, helper });
  const done = () => tmp && rmSync(tmp, { recursive: true, force: true });
  return await new Promise<T>((resolve, reject) => {
    const child = spawn(binary, args, {
      stdio: ["pipe", "pipe", "pipe", fd],
      env: { PATH: "/usr/bin:/bin", HOME: tmp ?? "/tmp", TMPDIR: tmp ?? "/tmp", LANG: "C.UTF-8" },
      ...(tmp ? { cwd: "/" } : {}),
    });
    closeSync(fd);
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), current.timeoutMs ?? 10 * 60_000);
    child.stdout!.setEncoding("utf8").on("data", (chunk: string) => (out = (out + chunk).slice(-1_000_000)));
    child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (err = (err + chunk).slice(-2000)));
    child.on("error", (error) => {
      clearTimeout(timer);
      done();
      reject(refuse(`Couldn't start the git sandbox: ${error.message}`));
    });
    child.on("close", () => {
      clearTimeout(timer);
      done();
      let answer: BotGitAnswer;
      try {
        answer = JSON.parse(out.trim().split("\n").at(-1) ?? "");
      } catch {
        return reject(new Error(err.trim().split("\n").at(-1) || "The sandboxed git stopped."));
      }
      if (answer.ok) resolve(answer.value as T);
      else reject(answer.unsafe ? new UnsafeRepository(answer.message) : new Error(answer.message));
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(JSON.stringify({ ...call, dir: botDir }));
  });
}
