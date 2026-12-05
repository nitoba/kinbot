// fork: the gateway writes into folders a bot controls (its own folder, an adopted project). The bot can put
// links there, or swap the folder itself for one, so every such write checks the root, each folder on the way
// down and the file itself with lstat, writes a new temp file that can't already exist, and renames it into
// place. A link anywhere from the root down is refused. Links above the root (macOS's /var, a symlinked ~/code)
// are the user's, not the bot's, and are followed.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const refuse = (file: string, why: string) =>
  Object.assign(new Error(`Refusing to write ${file}: ${why}`), { status: 409, code: "EUNSAFEPATH" });

const missing = (error: NodeJS.ErrnoException) => {
  if (error.code === "ENOENT") return null;
  throw error;
};

const alreadyThere = (error: NodeJS.ErrnoException) => {
  if (error.code !== "EEXIST") throw error;
};

/** Makes `dir`, which must be `root` or inside it, refusing a link at `root` or at any folder between. */
export async function mkdirInside(root: string, dir: string) {
  const relative = path.relative(root, dir);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw refuse(dir, `it isn't inside ${root}`);
  let current = path.resolve(root);
  const folderHere = async () => {
    if (!(await fs.lstat(current)).isDirectory()) throw refuse(dir, `${current} is a link or not a folder`);
  };
  await fs.mkdir(current, { recursive: true }).catch(alreadyThere);
  await folderHere();
  for (const part of relative ? relative.split(path.sep) : []) {
    current = path.join(current, part);
    await fs.mkdir(current).catch(alreadyThere);
    await folderHere();
  }
  return current;
}

/** Writes `file`, which must be inside `root`, without following a link at it, at `root` or at any folder between. */
export async function writeInside(root: string, file: string, content: string | Uint8Array, mode?: number) {
  const relative = path.relative(root, file);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    throw refuse(file, `it isn't inside ${root}`);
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
