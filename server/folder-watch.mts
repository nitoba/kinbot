// Watches a folder and the folders in it that matter, one watch each. Node's own recursive watch looks into every new folder outside of
// any call of ours, so one it can't read ended the process, and Bun's stopped watching everything at the first error. Here an error is
// that folder's alone: it is logged once for its kind, the rest goes on being watched, and the folder is tried again at each regular
// look (`rescanMs`). A link inside is never followed, so none can lead in a circle or elsewhere; `root` itself may be the person's link.
import { lstatSync, readdirSync, statSync, watch as fsWatch } from "node:fs";
import path from "node:path";

type Watcher = { close: () => void; on: (event: "error", listener: (error: Error) => void) => unknown };
export type WatchFolder = (dir: string, listener: (event: string, name: string | Buffer | null) => void) => Watcher;

/** Folders watched at most: every program of the person shares the system's limit. */
const MAX_FOLDERS = 4_000;

const codeOf = (error: unknown) =>
  (error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : String(error));
const gone = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(codeOf(error));

export function watchFolders({
  root,
  wanted,
  onChange,
  log,
  rescanMs = 60_000,
  maxFolders = MAX_FOLDERS,
  watch = (dir, listener) => fsWatch(dir, { persistent: false }, listener),
}: {
  root: string;
  /** Whether a folder inside, by its path from `root`, is watched too. */
  wanted: (rel: string) => boolean;
  /** Something changed at this path from `root`; null when the system doesn't say where. */
  onChange: (rel: string | null) => void;
  log: (line: string) => void;
  rescanMs?: number;
  maxFolders?: number;
  watch?: WatchFolder;
}) {
  const watched = new Map<string, { id: string; watcher: Watcher }>();
  const told = new Set<string>();
  let closed = false;

  const failed = (rel: string, error: unknown) => {
    const code = codeOf(error);
    if (told.has(code)) return;
    told.add(code);
    log(
      `couldn't watch ${path.join(root, rel)} (${code}): what changes there is seen at the next regular look. Others like it aren't logged.`,
    );
  };
  const drop = (rel: string) => {
    for (const [at, { watcher }] of watched) {
      if (at !== rel && rel !== "" && !at.startsWith(rel + path.sep)) continue;
      watched.delete(at);
      try {
        watcher.close();
      } catch {} // already closed by its own error
    }
  };
  /** The folder's identity, so one made again under the same name is watched anew; null when it isn't a folder. */
  const identity = (rel: string) => {
    try {
      const stat = rel === "" ? statSync(root) : lstatSync(path.join(root, rel));
      return stat.isDirectory() ? `${stat.dev}:${stat.ino}:${stat.birthtimeMs}` : null;
    } catch (error) {
      if (!gone(error)) failed(rel, error);
      return null;
    }
  };

  /** Watches `rel` if it isn't yet. `inside`: looks into it even so. `tell`: what is found in a folder not watched before is news. */
  function add(rel: string, { inside, tell }: { inside: boolean; tell: boolean }) {
    if (closed) return;
    const id = identity(rel);
    const known = watched.get(rel);
    if (known && known.id !== id) drop(rel);
    if (id === null) return;
    const isNew = known?.id !== id;
    if (isNew) {
      if (watched.size >= maxFolders) return failed(rel, new Error(`over ${maxFolders} folders`));
      try {
        const watcher = watch(path.join(root, rel), (_event, name) => changed(rel, name));
        watched.set(rel, { id, watcher });
        watcher.on("error", (error) => {
          if (watched.get(rel)?.watcher === watcher) drop(rel);
          if (!gone(error)) failed(rel, error);
        });
      } catch (error) {
        if (!gone(error)) failed(rel, error);
        return;
      }
    }
    if (!isNew && !inside) return;
    let entries;
    try {
      entries = readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch (error) {
      if (!gone(error)) failed(rel, error);
      return;
    }
    for (const entry of entries) {
      const at = path.join(rel, entry.name);
      if (isNew && tell) onChange(at);
      if (entry.isDirectory() && wanted(at)) add(at, { inside, tell });
    }
  }
  function changed(rel: string, name: string | Buffer | null) {
    if (closed) return;
    if (name === null) {
      onChange(null);
      return add(rel, { inside: true, tell: true });
    }
    const at = path.join(rel, String(name));
    onChange(at);
    if (wanted(at)) add(at, { inside: false, tell: true });
  }

  add("", { inside: true, tell: false });
  if (!watched.size && !told.size) failed("", new Error("it isn't there"));
  const rescan = setInterval(() => add("", { inside: true, tell: true }), rescanMs);
  rescan.unref();
  return {
    /** How many folders are watched now. */
    size: () => watched.size,
    close() {
      closed = true;
      clearInterval(rescan);
      drop("");
    },
  };
}

/** On a Mac one watch covers a whole tree, and none of its folders can fail alone. Its error is logged; the regular look goes on. */
export function watchWhole(
  root: string,
  onChange: (rel: string | null) => void,
  log: (line: string) => void,
  watch: (dir: string, listener: (event: string, name: string | null) => void) => Watcher = (dir, listener) =>
    fsWatch(dir, { recursive: true, persistent: false }, listener),
) {
  const stop = (error: unknown) =>
    log(`couldn't watch ${root} (${codeOf(error)}): what changes there is seen at the next regular look.`);
  try {
    const watcher = watch(root, (_event, name) => onChange(name));
    watcher.on("error", (error) => {
      watcher.close();
      stop(error);
    });
  } catch (error) {
    stop(error);
  }
}

/** What the gateway follows in the bots' folder: each bot's own files, its memory and library, and the memory bots share. */
export function botFolderWanted(rel: string): boolean {
  const [top, second, third] = rel.split(path.sep);
  if (rel.split(path.sep).some((part) => part === ".git" || part === "node_modules")) return false;
  if (top === ".botapp") return second === undefined || (second === "orgs" && rel.split(path.sep).length <= 3);
  if (second === undefined || second === "memory" || second === "library") return true;
  return second === ".bot" && (third === undefined || third === "memory");
}
