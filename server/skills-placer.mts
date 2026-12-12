// (#120) Where a skill's copy into a bot (and its removal) runs. The gateway runs as the user, and a bot can swap its
// own `.claude` for a link to the owner's `~/.claude` between any check and the next write (round-2 review, H-B: a loop of
// `mv -T --exchange` won every time). So with bots isolated the copy runs as a helper (`skills-place.mts`) inside a
// bubblewrap sandbox of the bot's own: the whole machine read-only, the owner's home replaced by an empty folder, and only the
// bot's folder writable, bound from a handle opened without following a link. A link the bot makes then reaches only what the
// bot already reaches. With isolation off a bot already writes anywhere the user can, so the copy runs in the gateway.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { macHelperProfile } from "./isolation-macos.mts";
import { currentRuntime, runtimeArgs } from "./runtime.mts";
import { NO_FOLDER, placeSkill, removePlaced, type PlaceRequest } from "./skills-place.mts";
import { emptyBunfig } from "./skills-runner.mts";

export type SkillsPlacer = {
  place(
    source: string,
    cwd: string,
    name: string,
    entry: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ folders: string[] }>;
  remove(cwd: string, name: string): Promise<boolean>;
};

/** In the gateway's own process: for bots that aren't isolated, and for tests that don't need a sandbox. */
export const inProcessPlacer: SkillsPlacer = {
  place: (source, cwd, name, entry, signal) => placeSkill(source, cwd, name, entry, signal),
  remove: (cwd, name) => removePlaced(cwd, name),
};

const refuse = (message: string) => Object.assign(new Error(message), { status: 409, code: "unsafe-folder" });

/** Whether this `bwrap` can bind a folder from an open handle (`--bind-fd`, bubblewrap 0.8+). */
function bindsFromHandle(bwrap: string): boolean {
  const help = spawnSync(bwrap, ["--help"], { encoding: "utf8", timeout: 5000 });
  return `${help.stdout ?? ""}${help.stderr ?? ""}`.includes("--bind-fd");
}

/** The bot's folder by its real path, the last part never a link: the one a handle opened with O_NOFOLLOW names. */
function realBotFolder(cwd: string): string {
  const resolved = path.resolve(cwd);
  try {
    return path.join(realpathSync(path.dirname(resolved)), path.basename(resolved));
  } catch {
    throw Object.assign(new Error(NO_FOLDER), { status: 409, code: "no-folder" });
  }
}

/**
 * The bubblewrap command for one helper run. fd 3 is the bot's folder (opened by the caller); it is bound writable at
 * `botDir`, and nothing else is: `/` is read-only, the owner's home is an empty tmpfs with the runtime, the helper's code and
 * the store's cache bound back read-only, and there is no network.
 */
export function sandboxArgs({
  botDir,
  home,
  binds,
  cache,
  runtime,
  runtimeFlags,
  helper,
}: {
  botDir: string;
  home: string;
  binds: string[];
  cache: string;
  runtime: string;
  runtimeFlags: string[];
  helper: string;
}): string[] {
  const bun = runtimeFlags.includes("--no-env-file");
  return [
    "--die-with-parent",
    "--new-session",
    "--unshare-all",
    "--ro-bind",
    "/",
    "/",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    home,
    ...[...new Set(binds)].flatMap((dir) => ["--ro-bind", dir, dir]),
    "--bind-fd",
    "3",
    botDir,
    "--chdir",
    cache,
    "--",
    runtime,
    ...runtimeFlags,
    ...(bun ? [`--config=${emptyBunfig(cache)}`] : []),
    helper,
  ];
}

export function createSkillsPlacer({
  dataRoot,
  isolated,
  bwrap,
  runtime = process.execPath,
  runtimeFlags = runtimeArgs(currentRuntime()),
  helper = fileURLToPath(new URL("./skills-place.mts", import.meta.url)),
  home = homedir(),
  platform = process.platform,
}: {
  dataRoot: string;
  /** Read on every call: isolation can be turned on and off while the gateway runs. */
  isolated: () => boolean;
  /** The `bwrap` no bot can change (`findBwrap`), or null. */
  bwrap: () => string | null;
  runtime?: string;
  runtimeFlags?: string[];
  helper?: string;
  home?: string;
  /** (#78) On macOS the copy runs in a `sandbox-exec` profile (`macHelperProfile`) instead. */
  platform?: NodeJS.Platform;
}): SkillsPlacer {
  const cache = path.join(dataRoot, "skills-cache");
  let checked: { bwrap: string; ok: boolean } | null = null;

  function sandboxed(request: PlaceRequest, signal?: AbortSignal): Promise<unknown> {
    const binary = bwrap();
    if (!binary) throw refuse("Bots are isolated but bubblewrap isn't there, so Kinbot didn't touch the bot's folder.");
    const mac = platform === "darwin";
    if (!mac && checked?.bwrap !== binary) checked = { bwrap: binary, ok: bindsFromHandle(binary) };
    if (!mac && !checked!.ok)
      throw refuse("This bubblewrap is too old to copy a skill safely (it needs --bind-fd, version 0.8 or later).");
    mkdirSync(cache, { recursive: true });
    // The helper is sent this same real path: only it is bound inside, so a path through a link in the owner's home (an
    // empty tmpfs inside) would name nothing there.
    const botDir = request.cwd;
    let fd: number;
    try {
      // O_NOFOLLOW: a bot that made its own folder a link gets nothing; the mount is this very folder, whatever is renamed later.
      fd = openSync(botDir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        throw Object.assign(new Error(NO_FOLDER), { status: 409, code: "no-folder" });
      throw refuse("A link is in the way in this bot's folder, so nothing was written.");
    }
    const realHome = (() => {
      try {
        return realpathSync(home);
      } catch {
        return home;
      }
    })();
    const binds = [realpathSync(runtime), path.dirname(realpathSync(helper)), realpathSync(cache)];
    // (#78) macOS: the same shape as a `sandbox-exec` profile, with a temp folder of its own.
    let tmp: string | null = null;
    if (mac) {
      try {
        tmp = realpathSync(mkdtempSync(path.join(tmpdir(), "kinbot-skill-")));
      } catch (error) {
        closeSync(fd);
        throw refuse(`Couldn't make a temp folder for the sandbox: ${(error as Error).message}`);
      }
    }
    const bun = runtimeFlags.includes("--no-env-file");
    const args = tmp
      ? [
          "-p",
          macHelperProfile({ botDir, reads: [path.dirname(binds[0]!), ...binds], tmp, home: realHome }),
          realpathSync(runtime),
          ...runtimeFlags,
          ...(bun ? [`--config=${emptyBunfig(realpathSync(cache))}`] : []),
          realpathSync(helper),
        ]
      : sandboxArgs({
          botDir,
          home: realHome,
          binds,
          cache: realpathSync(cache),
          runtime: realpathSync(runtime),
          runtimeFlags,
          helper: realpathSync(helper),
        });
    return new Promise((resolve, reject) => {
      const child = spawn(binary, args, {
        stdio: ["pipe", "pipe", "pipe", fd],
        env: {
          PATH: "/usr/bin:/bin",
          HOME: tmp ?? "/tmp",
          LANG: process.env.LANG ?? "C.UTF-8",
          ...(tmp ? { TMPDIR: tmp } : {}),
        },
        ...(tmp ? { cwd: realpathSync(cache) } : {}),
      });
      closeSync(fd);
      const done = () => tmp && rmSync(tmp, { recursive: true, force: true });
      let out = "";
      let err = "";
      const onAbort = () => child.kill("SIGKILL");
      signal?.addEventListener("abort", onAbort, { once: true });
      child.stdout!.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
      child.stderr!.setEncoding("utf8").on("data", (chunk: string) => (err = (err + chunk).slice(-2000)));
      child.on("error", (error) => (done(), reject(refuse(`Couldn't start the sandbox: ${error.message}`))));
      child.on("close", () => {
        done();
        signal?.removeEventListener("abort", onAbort);
        if (signal?.aborted) return reject(Object.assign(new Error("Cancelled."), { code: "CANCELLED" }));
        const line = out.trim().split("\n").at(-1) ?? "";
        let answer: { ok: boolean; value?: unknown; code?: string; message?: string };
        try {
          answer = JSON.parse(line);
        } catch {
          return reject(refuse(err.trim().split("\n").at(-1) || "The sandboxed copy stopped."));
        }
        if (answer.ok) resolve(answer.value);
        else
          reject(
            Object.assign(new Error(answer.message ?? "It couldn't be copied."), { status: 409, code: answer.code }),
          );
      });
      child.stdin!.on("error", () => {});
      child.stdin!.end(JSON.stringify(request));
    });
  }

  return {
    async place(source, cwd, name, entry, signal) {
      if (!isolated()) return inProcessPlacer.place(source, cwd, name, entry, signal);
      return (await sandboxed(
        { op: "place", source: realpathSync(source), cwd: realBotFolder(cwd), name, entry },
        signal,
      )) as {
        folders: string[];
      };
    },
    async remove(cwd, name) {
      if (!isolated()) return inProcessPlacer.remove(cwd, name);
      return ((await sandboxed({ op: "remove", cwd: realBotFolder(cwd), name })) as { removed: boolean }).removed;
    },
  };
}
