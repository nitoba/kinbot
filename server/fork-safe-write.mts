// fork: the gateway writes into folders a bot controls (its own folder, an adopted project). The bot can put
// links there, or swap the folder itself for one, so every such write checks the root, each folder on the way
// down and the file itself with lstat, writes a new temp file that can't already exist, and renames it into
// place. Deletes check the root and each folder the same way; the last part may be a link, which rm and rmdir
// remove without following. A link anywhere from the root down is refused. Links above the root (macOS's /var,
// a symlinked ~/code) are the user's, not the bot's, and are followed.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const refuse = (file: string, why: string, doing = "write") =>
  Object.assign(new Error(`Refusing to ${doing} ${file}: ${why}`), { status: 409, code: "EUNSAFEPATH" });

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
};

const alreadyThere = (error: NodeJS.ErrnoException) => {
  if (error.code !== "EEXIST") throw error;
};

const inside = (root: string, file: string) => {
  const relative = path.relative(root, file);
  return relative.startsWith("..") || path.isAbsolute(relative) ? null : relative;
};

/**
 * Checks `root` and every folder from it down to `dir` with lstat, refusing a link or a file among them. `make`
 * makes the missing ones; without it, a missing one returns null.
 */
async function folderChain(root: string, dir: string, make: boolean, doing: string): Promise<string | null> {
  const relative = inside(root, dir);
  if (relative === null) throw refuse(dir, `it isn't inside ${root}`, doing);
  let current = path.resolve(root);
  for (const part of ["", ...(relative ? relative.split(path.sep) : [])]) {
    current = path.join(current, part);
    if (make) await fs.mkdir(current, { recursive: !part }).catch(alreadyThere);
    const found = await fs.lstat(current).catch(missing);
    if (!found) return null;
    if (!found.isDirectory()) throw refuse(dir, `${current} is a link or not a folder`, doing);
  }
  return current;
}

/** Makes `dir`, which must be `root` or inside it, refusing a link at `root` or at any folder between. */
export async function mkdirInside(root: string, dir: string) {
  return (await folderChain(root, dir, true, "write"))!;
}

/** Whether `dir` is a folder, refusing a link at `root`, at `dir` or at any folder between. */
export async function folderInside(root: string, dir: string) {
  return Boolean(await folderChain(root, dir, false, "use"));
}

/**
 * Removes `target`, which must be inside `root`, refusing a link at `root` or at any folder between. A link at
 * `target` itself is removed, never followed. A missing `target` is fine. "tree" removes a folder and all it
 * holds; "empty folder" removes a folder only when it is empty.
 */
export async function removeInside(root: string, target: string, what: "file" | "tree" | "empty folder" = "file") {
  if (!inside(root, target)) throw refuse(target, `it isn't inside ${root}`, "remove");
  const dir = await folderChain(root, path.dirname(path.resolve(target)), false, "remove");
  if (!dir) return;
  const at = path.join(dir, path.basename(target));
  if (what !== "empty folder") return fs.rm(at, { force: true, recursive: what === "tree" });
  await fs.rmdir(at).catch((error: NodeJS.ErrnoException) => {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST", "ENOTDIR"].includes(error.code ?? "")) throw error;
  });
}

/** Writes `file`, which must be inside `root`, without following a link at it, at `root` or at any folder between. */
export async function writeInside(root: string, file: string, content: string | Uint8Array, mode?: number) {
  if (!inside(root, file)) throw refuse(file, `it isn't inside ${root}`);
  const dir = await mkdirInside(root, path.dirname(path.resolve(file)));
  const target = path.join(dir, path.basename(file));
  const existing = await fs.lstat(target).catch(missing);
  if (existing && !existing.isFile()) throw refuse(file, "it is a link or not a file");
  const temp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    // "wx" creates the file or fails: it never opens something already there, a link included.
    await fs.writeFile(temp, content, { flag: "wx", mode: mode ?? (existing ? existing.mode & 0o777 : 0o644) });
    await renameReplacing(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Windows briefly refuses to replace a file another reader has open. */
async function renameReplacing(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fs.rename(from, to);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || attempt >= 10 || !["EPERM", "EACCES", "EBUSY"].includes(code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20 * attempt));
    }
  }
}

// macOS and Windows file systems ignore case by default, so `/Users/Me` and `/users/me` are one folder there.
// Folding case on those platforms can only make holdsFolder answer yes more often, which refuses more.
const foldCase = process.platform === "darwin" || process.platform === "win32";

/** `file` with every link resolved; a missing tail is kept as written after its nearest existing folder. */
async function realPath(file: string): Promise<string> {
  const resolved = path.resolve(file);
  const real = await fs.realpath(resolved).catch(missing);
  if (real) return real;
  const parent = path.dirname(resolved);
  return parent === resolved ? resolved : path.join(await realPath(parent), path.basename(resolved));
}

/** Whether `outer` is `inner` or a folder above it, by real path, so a link on either path can't hide it. */
export async function holdsFolder(outer: string, inner: string) {
  let [a, b] = await Promise.all([realPath(outer), realPath(inner)]);
  if (foldCase) [a, b] = [a.toLowerCase(), b.toLowerCase()];
  const relative = path.relative(a, b);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
