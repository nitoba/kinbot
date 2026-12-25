// T3 makes the git worktrees of a bot's repository (`~/.t3/worktrees/<project>/<branch>`) when a thread starts in one, and the
// wrapper counts a session there as a bot's only when the gateway's list names the worktree (`BOT_WORKTREES_NAME`). The list was rebuilt every
// 45 s, so a brand-new worktree was a bot session with no bot folder until the next round. The gateway never makes a worktree itself, so it
// can't refresh when it does; it watches the folders T3 makes them in and refreshes the list as soon as one appears, and again a few times
// while T3 finishes recording the thread (the list comes from T3's own record, which can be written after the folder is made).
//
// Two levels are watched, not the whole tree (a checkout has thousands of folders): the worktrees' folder for a new project folder, and each
// project folder for a new worktree. A worktree whose branch name has a slash is a folder inside a folder; one made inside a folder that was
// already there is found by the regular round.
import { lstatSync, readdirSync, realpathSync, watch as fsWatch, type FSWatcher } from "node:fs";
import path from "node:path";

export const REFRESH_DELAYS_MS = [200, 1_500, 5_000, 15_000];

type Watcher = Pick<FSWatcher, "close"> & { on?: (event: "error", listener: (error: Error) => void) => unknown };
type Watch = (dir: string, listener: () => void) => Watcher;
const defaultWatch: Watch = (dir, listener) => fsWatch(dir, { persistent: false }, () => listener());

export function watchWorktreeRoots({
  roots,
  refresh,
  delaysMs = REFRESH_DELAYS_MS,
  rescanMs = 5_000,
  watch = defaultWatch,
  log = () => {},
}: {
  /** The folders T3 makes worktrees in (one level of project folders, then the worktrees). */
  roots: string[];
  /** Rebuilds the list. Called more than once for one new worktree, so it must be idempotent (it is: it rebuilds the whole list). */
  refresh: () => void;
  delaysMs?: number[];
  /** How often a root that doesn't exist yet (T3 makes it with its first worktree) is looked for. */
  rescanMs?: number;
  watch?: Watch;
  log?: (line: string) => void;
}) {
  const watchers = new Map<string, Watcher>();
  const told = new Set<string>();
  /** Logged once for each folder: it is tried again at every look (`rescanMs`). */
  const failed = (dir: string, error: Error) => {
    if (told.has(dir)) return;
    told.add(dir);
    log(`worktrees: couldn't watch ${dir}: ${error.message}`);
  };
  let timers: ReturnType<typeof setTimeout>[] = [];
  let closed = false;

  const changed = () => {
    if (closed) return;
    for (const timer of timers) clearTimeout(timer);
    timers = delaysMs.map((delay) => {
      const timer = setTimeout(refresh, delay);
      timer.unref?.();
      return timer;
    });
    attach(); // a new project folder is a new place to watch
  };
  /** A real folder, not a link to one: a link is never followed, so a link in the worktrees' folder can't make the gateway watch somewhere else. */
  const isFolder = (dir: string) => {
    try {
      return lstatSync(dir).isDirectory();
    } catch {
      return false;
    }
  };
  const folders = (dir: string): string[] => {
    try {
      return readdirSync(dir)
        .map((name) => path.join(dir, name))
        .filter(isFolder);
    } catch {
      return [];
    }
  };
  /** A watcher on a folder that was removed or renamed away watches nothing: it goes, so a folder made again under that name is watched anew. */
  const forgetGone = () => {
    for (const [dir, watcher] of watchers) {
      if (isFolder(dir)) continue;
      watcher.close();
      watchers.delete(dir);
    }
  };
  /** Watches a folder not watched yet; true when it is a new one. */
  const ensure = (dir: string) => {
    if (watchers.has(dir)) return false;
    try {
      const watcher = watch(dir, changed);
      watchers.set(dir, watcher);
      watcher.on?.("error", (error) => {
        watcher.close();
        if (watchers.get(dir) === watcher) watchers.delete(dir);
        failed(dir, error);
      });
      return true;
    } catch (error) {
      failed(dir, error as Error);
      return false;
    }
  };
  /** How many folders are watched now that weren't. */
  function attach() {
    let added = 0;
    if (closed) return added;
    forgetGone();
    for (const configured of roots) {
      // The root is the gateway's own setting (T3's data may live on another disk behind a link): resolved. What is inside it is not.
      let root = configured;
      try {
        root = realpathSync(configured);
      } catch {
        continue; // not there yet
      }
      if (!isFolder(root)) continue;
      if (ensure(root)) added += 1;
      for (const project of folders(root)) if (ensure(project)) added += 1;
    }
    return added;
  }
  attach();
  // A folder that appeared with no event to say so (T3 makes `worktrees/<project>` in one go, or the folder was made before we looked) is news too.
  const rescan = setInterval(() => void (attach() > 0 && changed()), rescanMs);
  rescan.unref?.();
  return {
    close() {
      closed = true;
      clearInterval(rescan);
      for (const timer of timers) clearTimeout(timer);
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
    },
  };
}
