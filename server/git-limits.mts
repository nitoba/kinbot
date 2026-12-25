// What any git Kinbot starts in a folder a bot writes may use: a limit of memory, beside those of time and output that each caller sets.
// Over it, git stops with an error, and nothing else does.
//
// `ulimit -d` counts what a process keeps in memory of its own, and not the files it maps, so a big pack is no reason to stop. The shell
// becomes git (`exec`): the same process to end. On macOS the system takes this limit and doesn't hold a process to it, and Windows has
// none to set from here: there, only the time and the output are limited.
export const GIT_MEMORY_KB = 1 << 20;

/** What to start for `git <args>` with its memory limited, where the system can. */
export function limitedGit(git: string, args: string[], platform: NodeJS.Platform = process.platform) {
  if (platform !== "linux") return { command: git, args };
  // One that is there already and is lower stays: it can't be raised, or was set for a reason.
  const script =
    'now=$(ulimit -d) && { [ "$now" != unlimited ] && [ "$now" -le "$1" ] || ulimit -d "$1"; } && shift && exec "$@"';
  return { command: "/bin/sh", args: ["-c", script, "git", String(GIT_MEMORY_KB), git, ...args] };
}

/**
 * An error of what `limitedGit` started, as if git had been started by name: the shell's 127 is a git that isn't there, and its message is
 * what git said, never the line it was started with.
 */
export function gitError<T extends Error & { code?: unknown; signal?: unknown }>(error: T, stderr: string) {
  if (error.code === 127) error.code = "ENOENT";
  // A number is git's own status, and a signal is what ended it; the rest (too much output) says itself what it is.
  if (typeof error.code === "number" || error.signal || error.code === "ENOENT")
    error.message = stderr.trim() || `git stopped (${String(error.signal ?? error.code)})`;
  return Object.assign(error, { stderr });
}

/** Whether git stopped for want of memory: its status is then the one it has for "no repository" and "no such commit". */
export const outOfMemory = (error: unknown) =>
  /out of memory|cannot allocate memory/i.test(String((error as { stderr?: unknown } | null)?.stderr ?? ""));
