// A bot's folder copied for a profile's move (profile-move.mts). The profile's bots may still be writing their own folders while
// it is copied (their T3 Code is the person's own process, left running), so nothing here trusts a path it checked a moment ago:
// a bot that swaps a folder it owns for a link to one it can't read (the keys' folder, ~/.ssh) between a check and a read would
// have the gateway copy that folder into the bot's new one.
//
// So the copy walks by open handles, never by a path checked earlier. Every folder is opened without following a link and checked
// (device and inode) to be the one that was looked at; what is in it is then reached through that handle:
// - Linux: through `/proc/self/fd/<handle>/<name>`, which names the folder the handle holds, whatever is renamed or swapped later.
// - macOS (no /proc): by its path from the bot's folder down, opened with O_NOFOLLOW_ANY, so a link anywhere on the way is refused
//   by the system itself; a listing read through a swapped folder gives names only, and each one is then opened that same way.
// - Anywhere else nothing is copied (Kinbot runs on Linux and macOS).
// Every file is opened without blocking (a file swapped for a pipe can't hold the move) and checked to be the file that was looked
// at. A link is copied only when it is relative and has no `..`: such a link can only lead further into the folder it is in.
import { constants, existsSync, promises as fs, type BigIntStats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";

/** Why a copy stopped: said to the owner (the catalog has these sentences). */
export class CopyRefused extends Error {}

export const COPY_CHANGED = "A file in a bot's folder changed while it was copied. Try again.";
export const COPY_TOO_MANY = "A bot's folder holds too many files to move.";
export const COPY_SPARSE =
  "A bot's folder holds a sparse file (far bigger than the disk space it takes), so it isn't moved. Delete it, then try again.";
export const COPY_NO_SPACE =
  "There isn't enough free disk space for the bots' folders. Free some space, then try again.";
export const COPY_UNSAFE = "This system can't copy a bot's folder safely, so nothing was moved.";

/** What the disk must keep free after a move (1 GiB): the gateway, T3 Code and the bots go on writing. */
export const SPACE_MARGIN = 1024 ** 3;
/**
 * A file whose size passes the space it takes on disk by more than this (16 MiB) is sparse: copied, it would take its whole size.
 * A little slack, because a compressed file system (btrfs, ZFS) shows a small file taking less than its size.
 */
export const SPARSE_SLACK = 16 * 1024 ** 2;

export const isSparse = (stats: { size: number | bigint; blocks: number | bigint }) =>
  Number(stats.size) - Number(stats.blocks) * 512 > SPARSE_SLACK;

/** macOS's O_NOFOLLOW_ANY (sys/fcntl.h): no link anywhere in the path. Node doesn't name it. */
const O_NOFOLLOW_ANY = 0x2000_0000;

type Mode = "proc" | "nofollow-any";
let mode: Mode | null | undefined;
function walkMode(): Mode | null {
  if (mode === undefined)
    mode =
      process.platform === "linux" && existsSync("/proc/self/fd")
        ? "proc"
        : process.platform === "darwin"
          ? "nofollow-any"
          : null;
  return mode;
}

/** A folder being copied: its open handle, and its path from the bot's folder down (macOS reaches it by that path). */
type Dir = { handle: FileHandle; path: string };

/** What may still be written, shared by every bot of a move: a move stops when it passes it. */
export type CopyBudget = { left: number };

/**
 * Copies a bot's folder to `to` (which doesn't exist). Files keep their mode and times. A link is copied only when it is relative
 * and has no `..`. The files in `notCopied` (paths from the folder, with `/`) are left. Returns how many links were left.
 */
export async function copyBotFolder(
  from: string,
  to: string,
  { notCopied, budget, maxEntries }: { notCopied: ReadonlySet<string>; budget: CopyBudget; maxEntries: number },
): Promise<number> {
  const how = walkMode();
  if (!how) throw new CopyRefused(COPY_UNSAFE);
  const extra =
    (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0) | (how === "nofollow-any" ? O_NOFOLLOW_ANY : 0);
  const at = (dir: Dir, name: string) =>
    how === "proc" ? `/proc/self/fd/${dir.handle.fd}/${name}` : path.join(dir.path, name);
  const listing = (dir: Dir) => (how === "proc" ? `/proc/self/fd/${dir.handle.fd}` : dir.path);

  /** Opens what `looked` described, never through a link, and only if it is still that very folder or file. */
  async function openSame(file: string, looked: BigIntStats, folder: boolean): Promise<FileHandle> {
    let handle: FileHandle;
    try {
      handle = await fs.open(file, constants.O_RDONLY | (folder ? (constants.O_DIRECTORY ?? 0) : 0) | extra);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ELOOP" || code === "ENOTDIR" || code === "ENOENT" || code === "ENXIO" || code === "EMLINK")
        throw new CopyRefused(COPY_CHANGED);
      throw error;
    }
    try {
      const opened = await handle.stat({ bigint: true });
      const kind = folder ? opened.isDirectory() : opened.isFile();
      if (!kind || opened.dev !== looked.dev || opened.ino !== looked.ino) throw new CopyRefused(COPY_CHANGED);
      if (!folder && isSparse(opened)) throw new CopyRefused(COPY_SPARSE);
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  let left = 0;
  let entries = 0;
  async function copyDir(dir: Dir, dest: string, rel: string) {
    await fs.mkdir(dest, { mode: 0o700 });
    for (const name of await fs.readdir(listing(dir))) {
      if (++entries > maxEntries) throw new CopyRefused(COPY_TOO_MANY);
      const relative = rel ? `${rel}/${name}` : name;
      if (notCopied.has(relative)) continue;
      const source = at(dir, name);
      let stats: BigIntStats;
      try {
        stats = await fs.lstat(source, { bigint: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; // gone since it was listed: nothing to copy
        throw error;
      }
      const target = path.join(dest, name);
      if (stats.isDirectory()) {
        const handle = await openSame(source, stats, true);
        try {
          await copyDir({ handle, path: path.join(dir.path, name) }, target, relative);
        } finally {
          await handle.close();
        }
        await fs.chmod(target, Number(stats.mode) & 0o777).catch(() => {});
      } else if (stats.isSymbolicLink()) {
        const link = await fs.readlink(source);
        if (path.isAbsolute(link) || link.split(/[\\/]/u).includes("..")) left += 1;
        else await fs.symlink(link, target);
      } else if (stats.isFile()) {
        if (isSparse(stats)) throw new CopyRefused(COPY_SPARSE);
        if (Number(stats.size) > budget.left) throw new CopyRefused(COPY_NO_SPACE);
        const handle = await openSame(source, stats, false);
        try {
          const out = await fs.open(target, "wx", Number(stats.mode) & 0o777);
          try {
            const chunk = Buffer.allocUnsafe(1 << 20);
            for (;;) {
              const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
              if (!bytesRead) break;
              // A file that grows while it is read counts as it grows.
              budget.left -= bytesRead;
              if (budget.left < 0) throw new CopyRefused(COPY_NO_SPACE);
              await out.write(chunk, 0, bytesRead);
            }
          } finally {
            await out.close();
          }
        } finally {
          await handle.close();
        }
        await fs.utimes(target, stats.atime, stats.mtime).catch(() => {});
      }
      // sockets, pipes and devices aren't data
    }
  }

  // The bot's folder itself by its real path, the last part never a link: under it, `path` never passes a link (macOS).
  const resolved = path.resolve(from);
  const rootPath = path.join(await fs.realpath(path.dirname(resolved)), path.basename(resolved));
  const rootStats = await fs.lstat(rootPath, { bigint: true });
  if (!rootStats.isDirectory()) throw new CopyRefused(COPY_CHANGED);
  const root = await openSame(rootPath, rootStats, true);
  try {
    await copyDir({ handle: root, path: rootPath }, to, "");
  } finally {
    await root.close();
  }
  return left;
}

/** Bytes this move may write in `dir`'s file system: what is free there, less `SPACE_MARGIN`. */
export async function spaceFor(dir: string, free?: (dir: string) => Promise<number>): Promise<number> {
  const available = free
    ? await free(dir)
    : await fs.statfs(dir).then((stats) => Number(stats.bavail) * Number(stats.bsize));
  return Math.max(0, available - SPACE_MARGIN);
}
