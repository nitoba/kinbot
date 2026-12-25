// The gateway writes into folders a bot controls (its own folder, an adopted project). The bot can put
// links there, or swap the folder itself for one, so every such write checks the root, each folder on the way
// down and the file itself with lstat, writes a new temp file that can't already exist, and renames it into
// place. Deletes check the root and each folder the same way; the last part may be a link, which rm and rmdir
// remove without following. A link anywhere from the root down is refused. Links above the root (macOS's /var,
// a symlinked ~/code) are the user's, not the bot's, and are followed.
import { randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  promises as fs,
  linkSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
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
 * What a write may make. `makeRoot`: `root` itself too, when it is missing. Without it a missing `root` is an ENOENT: a bot's
 * folder is made only by what makes the bot, so a writer that read the roster before the bot was deleted (the provisioner, a
 * managed file, a memory save) can never make it again, as a folder with no bot and no organization (#306).
 * `aside`: the name the file that is replaced keeps (`keepReplaced`). `mtime`: the new one's date.
 */
export type WriteOptions = { makeRoot?: boolean; aside?: string; mtime?: Date };

const gone = (root: string, doing: string) =>
  Object.assign(new Error(`Refusing to ${doing} in ${root}: it is gone`), { status: 404, code: "ENOENT" });

/**
 * Checks `root` and every folder from it down to `dir` with lstat, refusing a link or a file among them. `make`
 * makes the missing ones below `root` (and `root` with `makeRoot`); without it, a missing one returns null.
 */
async function folderChain(
  root: string,
  dir: string,
  make: boolean,
  doing: string,
  { makeRoot = false }: WriteOptions = {},
): Promise<string | null> {
  const relative = inside(root, dir);
  if (relative === null) throw refuse(dir, `it isn't inside ${root}`, doing);
  let current = path.resolve(root);
  for (const part of ["", ...(relative ? relative.split(path.sep) : [])]) {
    current = path.join(current, part);
    // A folder below the root is made on its own, never with its parents: one whose root went meanwhile fails, not makes it.
    if (make && (part || makeRoot)) await fs.mkdir(current, { recursive: !part }).catch(alreadyThere);
    const found = await fs.lstat(current).catch(missing);
    if (!found) {
      if (make) throw gone(root, doing);
      return null;
    }
    if (!found.isDirectory()) throw refuse(dir, `${current} is a link or not a folder`, doing);
  }
  return current;
}

/** Makes `dir`, which must be `root` or inside it, refusing a link at `root` or at any folder between. */
export async function mkdirInside(root: string, dir: string, options?: WriteOptions) {
  return (await folderChain(root, dir, true, "write", options))!;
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

/**
 * The files `writeInside` writes over instead of replacing: the ones a running session has mounted (`people-lock.mts`), whose mount a
 * rename would undo in every session. How, without losing one, is `written-over.mts`.
 */
export type WriteOver = {
  which: (file: string) => boolean;
  write: (file: string, content: string | Uint8Array, mode: number) => Promise<void>;
  /** `file` was replaced whole. */
  replaced: (file: string) => Promise<void>;
};
let writtenOver: WriteOver | null = null;
export function writeOver(how: WriteOver | null) {
  writtenOver = how;
}

/** Writes `file`, which must be inside `root`, without following a link at it, at `root` or at any folder between. */
export async function writeInside(
  root: string,
  file: string,
  content: string | Uint8Array,
  mode?: number,
  options?: WriteOptions,
) {
  if (!inside(root, file)) throw refuse(file, `it isn't inside ${root}`);
  const dir = await mkdirInside(root, path.dirname(path.resolve(file)), options);
  const target = path.join(dir, path.basename(file));
  const existing = await fs.lstat(target).catch(missing);
  if (existing && !existing.isFile()) throw refuse(file, "it is a link or not a file");
  if (existing?.nlink === 1 && writtenOver?.which(target))
    return writtenOver.write(target, content, mode ?? existing.mode & 0o777);
  const temp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    // "wx" creates the file or fails: it never opens something already there, a link included.
    await fs.writeFile(temp, content, { flag: "wx", mode: mode ?? (existing ? existing.mode & 0o777 : 0o644) });
    if (options?.mtime) await fs.utimes(temp, options.mtime, options.mtime);
    await renameReplacing(temp, target, options?.aside);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
  await writtenOver?.replaced(target);
}

/** Windows has no O_NOFOLLOW, and there an open follows a link: the name is looked at first. */
const NO_LINK_FLAG = constants.O_NOFOLLOW as number | undefined;
const linkRefused = (file: string) => Object.assign(new Error(`${file} is a link`), { code: "ELOOP" });

/** Opens the file itself to read it, never a link at its name (ELOOP, as POSIX answers). */
export async function openNoLink(file: string) {
  if (NO_LINK_FLAG === undefined && (await fs.lstat(file)).isSymbolicLink()) throw linkRefused(file);
  return fs.open(file, constants.O_RDONLY | (NO_LINK_FLAG ?? 0));
}

/** `openNoLink`, for the callers that read at start. */
export function openNoLinkSync(file: string): number {
  if (NO_LINK_FLAG === undefined && lstatSync(file).isSymbolicLink()) throw linkRefused(file);
  return openSync(file, constants.O_RDONLY | (NO_LINK_FLAG ?? 0));
}

// O_EXCL alone already refuses a link at the temp name; O_NOFOLLOW says so outright.
const NEW_FILE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
const tempBeside = (file: string) => path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);

/** (#175) The folders below which `replaceFile` checks every folder on the way, and whether it does now. */
let fixedRoots: { roots: string[]; on: () => boolean } | null = null;

/**
 * (#175) From now on, while `on()` (bots are isolated), `replaceFile` refuses to write a file below one of `roots` when a
 * folder between that root and the file is a link or not a folder: a bot that swapped `.botapp/machines` for a link would
 * otherwise have the gateway's `cache.json` land where the link points. The roots themselves may be links (the person's:
 * `.botapp` on another disk). With bots not isolated they can write anything anyway, and nothing is checked.
 */
export function checkFoldersBelow(roots: string[], on: () => boolean) {
  fixedRoots = { roots: roots.map((root) => path.resolve(root)), on };
}

function assertFoldersAbove(file: string) {
  if (!fixedRoots?.on()) return;
  const dir = path.dirname(path.resolve(file));
  const root = fixedRoots.roots
    .filter((candidate) => inside(candidate, dir) !== null)
    .toSorted((a, b) => b.length - a.length)[0];
  if (!root) return;
  let current = root;
  for (const part of path.relative(root, dir).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const found = lstatSync(current, { throwIfNoEntry: false });
    if (!found) return; // nothing to write through: the write fails on its own
    if (!found.isDirectory()) throw refuse(file, `${current} is a link or not a folder`);
  }
}

/**
 * Writes `file` whole without ever writing through a link: the content goes into a new temp file beside it (one that
 * can't already exist, so a link planted there is refused), which is renamed over `file`. A link at `file` is replaced,
 * not followed. For the gateway's own files in folders a bot can write (`.botapp`, KINBOT_HOME): a fixed name there
 * is one a bot can point at Kinbot's keys, or at any file the user can write. The folders above are checked below the
 * roots `checkFoldersBelow` names, while bots are isolated.
 */
export async function replaceFile(
  file: string,
  content: string | Uint8Array,
  mode = 0o644,
  /** `sync`: on the disk before it takes the name. `aside`: the name the file that is replaced keeps (`keepReplaced`). `mtime`: its date. */
  { sync = false, aside, mtime }: { sync?: boolean; aside?: string; mtime?: Date } = {},
) {
  assertFoldersAbove(file);
  const temp = tempBeside(file);
  try {
    const handle = await fs.open(temp, NEW_FILE, mode);
    try {
      await handle.writeFile(content);
      if (sync) await flushed(handle);
    } finally {
      await handle.close();
    }
    if (mtime) await fs.utimes(temp, mtime, mtime);
    await renameReplacing(temp, file, aside);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** `replaceFile`, for the few writers that must stay synchronous. */
export function replaceFileSync(file: string, content: string | Uint8Array, mode = 0o644) {
  assertFoldersAbove(file);
  const temp = tempBeside(file);
  try {
    const fd = openSync(temp, NEW_FILE, mode);
    try {
      const bytes = typeof content === "string" ? Buffer.from(content) : content;
      for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/**
 * Writes a file the user may manage with a dotfiles tool (KINBOT_HOME's `.env`, `t3-token`). With isolation off a
 * link there is the user's, and the write goes through it. With isolation on, KINBOT_HOME is the bots' to write, so
 * a link there may be a bot's: it is replaced (`replaceFile`), and `warn` says so.
 */
export async function writeUserFile(
  file: string,
  content: string,
  {
    mode = 0o600,
    isolated,
    warn = console.warn,
  }: { mode?: number; isolated: boolean; warn?: (message: string) => void },
) {
  const linked = (await fs.lstat(file).catch(missing))?.isSymbolicLink();
  if (linked && !isolated) return fs.writeFile(file, content, { mode });
  if (linked)
    warn(`${file} was a link; with bots isolated, Kinbot replaced it with a plain file instead of writing through it.`);
  await saveHidden(file, content, { mode, isolated });
}

/** KINBOT_HOME's files a session hides by name and Kinbot saves with `saveHidden`. */
const SAVED_HIDDEN = [".env", "t3-token", "profiles.json", "personal-profile.json"];
/** A save on its way, in `profiles/` beside the file: the wrapper hides that folder whole. */
const savingFile = (file: string) => path.join(path.dirname(file), "profiles", `.saving-${path.basename(file)}`);

/** What was written is on the disk. Node's permission model (the fixtures') allows no flush at all, so there it isn't asked for. */
export async function flushed(handle: fs.FileHandle) {
  await handle.sync().catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ERR_ACCESS_DENIED") throw error;
  });
}

/**
 * Writes over the file itself, in one write filled out with new lines to the old length: a reader never finds it short, though one that
 * reads while it is written may get part of each text.
 */
export async function overwrite(file: string, content: string | Uint8Array, mode: number) {
  const handle = await fs.open(file, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const stats = await handle.stat();
    if (!stats.isFile() || stats.nlink > 1) throw refuse(file, "it is not a plain file, or it has another name");
    const bytes = typeof content === "string" ? Buffer.from(content) : content;
    const filled = Buffer.concat([bytes, Buffer.alloc(Math.max(0, stats.size - bytes.length), "\n")]);
    for (let at = 0; at < filled.length;) at += (await handle.write(filled, at, filled.length - at, at)).bytesWritten;
    await handle.truncate(bytes.length);
    if ((stats.mode & 0o777) !== mode) await handle.chmod(mode);
    await flushed(handle);
  } finally {
    await handle.close();
  }
}

/** Whether `file` can be written over: a plain file with one name. A bot can plant a link, or a second name for it. */
const plainFile = async (file: string) => {
  const stats = await fs.lstat(file).catch(missing);
  return Boolean(stats?.isFile() && stats.nlink === 1);
};

/**
 * Saves one of KINBOT_HOME's files that the isolation wrapper hides by name (#248). The wrapper mounts an empty file over it when a
 * session starts, and that mount stays on the file that was there: one renamed over it shows up in the sessions already
 * running. So with bots isolated the file is written over, never replaced. What a cut write would damage is first kept
 * whole in `profiles/`, which is hidden whole, and `finishSaves` ends it at the next start.
 */
export async function saveHidden(
  file: string,
  content: string,
  { mode = 0o600, isolated }: { mode?: number; isolated: boolean },
) {
  const saving = savingFile(file);
  if (isolated && SAVED_HIDDEN.includes(path.basename(file)) && (await plainFile(file))) {
    await fs.mkdir(path.dirname(saving), { recursive: true, mode: 0o700 });
    if ((await fs.lstat(path.dirname(saving))).isDirectory()) {
      const before = await fs.readFile(file, "utf8");
      await replaceFile(saving, JSON.stringify({ pid: process.pid, before, content }), 0o600);
      try {
        const kept = await fs.open(saving, "r+");
        await kept.sync().finally(() => kept.close());
        await overwrite(file, content, mode);
      } catch (error) {
        // It failed (a full disk): the file goes back to what it was, so a later start doesn't save this on its own. One
        // that can't go back keeps its copy, for `finishSaves`.
        const same = async () => (await fs.readFile(file, "utf8")) === before;
        if (!(await same().catch(() => false))) await overwrite(file, before, mode).catch(() => {});
        if (await same().catch(() => false)) await fs.rm(saving, { force: true }).catch(() => {});
        throw error;
      }
      return fs.rm(saving, { force: true });
    }
  }
  await replaceFile(file, content, mode);
  await fs.rm(saving, { force: true }).catch(() => {});
}

/**
 * Whether `now` is what a save of `content` over `before` leaves when it is cut: nothing written yet, or a part. Each byte is
 * the new one, the old one or a zero, and the file only gets shorter at the end. When it was saved says nothing: a cut save
 * is as new as an edit by hand. Anything else is an edit made since.
 */
export function cutSave(now: Buffer, before: Buffer, content: Buffer) {
  const filled = Buffer.concat([content, Buffer.alloc(Math.max(0, before.length - content.length), "\n")]);
  if (now.length !== content.length && (now.length < before.length || now.length > filled.length)) return false;
  return now.every((byte, at) => byte === filled[at] || byte === before[at] || byte === 0);
}

/** Ends a save of KINBOT_HOME's files a crash or a power cut stopped. At the start of the gateway and of every command. */
export async function finishSaves(kinbotHome: string) {
  for (const name of SAVED_HIDDEN) {
    const file = path.join(kinbotHome, name);
    const saving = savingFile(file);
    try {
      const stats = await fs.lstat(saving).catch(missing);
      if (!stats?.isFile()) continue;
      const { pid, before, content } = readSaving(await fs.readFile(saving, "utf8"));
      // Another process is saving it right now.
      if (pid !== process.pid && Date.now() - stats.mtimeMs < 10_000 && processAlive(pid)) continue;
      const cut =
        before !== null &&
        content !== null &&
        (await plainFile(file)) &&
        cutSave(await fs.readFile(file), Buffer.from(before), Buffer.from(content));
      if (cut) await overwrite(file, content, 0o600);
      else
        console.warn(`A save of ${file} that was cut off was dropped: the file changed since, or the copy is damaged.`);
      await fs.rm(saving, { force: true });
    } catch (error) {
      console.warn(`Couldn't finish saving ${file}:`, error instanceof Error ? error.message : error);
    }
  }
}

const asText = (value: unknown) => (typeof value === "string" ? value : null);
function readSaving(text: string) {
  try {
    const saved = JSON.parse(text) as { pid?: unknown; before?: unknown; content?: unknown } | null;
    return { pid: saved?.pid, before: asText(saved?.before), content: asText(saved?.content) };
  } catch {
    return { pid: null, before: null, content: null };
  }
}

export function processAlive(pid: unknown) {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * The first part of `file`, from the root down, that something with the user's rights could swap: a link (or a
 * non-folder) whose own folder the user can write. `null` when there is none. A link in a folder only root can write
 * (Silverblue's `/home`) can't be swapped by a bot and is followed. Parts not made yet end the walk.
 */
export function swappableLink(file: string): string | null {
  const whole = path.resolve(file);
  let current = path.parse(whole).root; // `C:\` on Windows, which isn't one of the parts below it
  for (const part of whole.slice(current.length).split(path.sep).filter(Boolean)) {
    const parent = current;
    current = path.join(current, part);
    let stats;
    try {
      stats = lstatSync(current);
    } catch {
      return null;
    }
    if (stats.isDirectory()) continue;
    try {
      accessSync(parent, constants.W_OK);
      return current;
    } catch {}
  }
  return null;
}

/**
 * (#175) SQLite opens its database and its `-wal`, `-shm` and `-journal` files by name, following a link. While bots are
 * isolated, a link at one of the companions is removed (a real one is never a link, and SQLite makes it again); a link at
 * the database itself is refused, with the change that fixes it.
 */
export async function unlinkedDatabase(
  file: string,
  { fix, warn = console.warn }: { fix: (link: string) => string | null; warn?: (message: string) => void },
) {
  if ((await fs.lstat(file).catch(missing))?.isSymbolicLink())
    throw Object.assign(
      refuse(file, "it is a link, and SQLite would write through it wherever it points", "open"),
      fix(file) ? { fix: fix(file) } : {},
    );
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    const companion = file + suffix;
    if (!(await fs.lstat(companion).catch(missing))?.isSymbolicLink()) continue;
    await fs.rm(companion);
    warn(`[isolation] ${companion} was a link, which SQLite would have written through; it was removed.`);
  }
}

/**
 * Makes `file` with `content` only when nothing is there, a link included (which a plain existence check follows: a
 * dangling link reads as missing, and writing then makes the file it points to). Says whether it made it.
 */
export async function createFileOnce(file: string, content: string, mode = 0o644) {
  try {
    // Windows makes the file a dangling link points to, even with O_EXCL.
    if (NO_LINK_FLAG === undefined && (await fs.lstat(file).catch(missing))) return false;
    await fs.writeFile(file, content, { flag: NEW_FILE, mode });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Gives the file at `file` a second name, right before another takes the first: what somebody wrote in it until then, or goes on writing in
 * it, is there. Nothing at `file`: nothing at `aside`.
 */
function keepReplaced(file: string, aside: string) {
  rmSync(aside, { force: true });
  try {
    linkSync(file, aside);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    // A disk without second names (exFAT), or a process that may not give one: a copy as it is now.
    const fd = openNoLinkSync(file);
    try {
      writeFileSync(aside, readFileSync(fd), { flag: "wx", mode: 0o600 });
    } finally {
      closeSync(fd);
    }
  }
}

/** Windows briefly refuses to replace a file another reader has open. */
async function renameReplacing(from: string, to: string, aside?: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      if (!aside) return await fs.rename(from, to);
      keepReplaced(to, aside);
      return renameSync(from, to); // with nothing in between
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

/** The file-system errors that mean a folder can't be read here: no permission (macOS answers EPERM without Full Disk Access), a link loop, a file on the way. */
const ACCESS_ERRORS = new Set(["EACCES", "EPERM", "ELOOP", "ENOTDIR"]);
/** The error code when `dir`'s real path can't be read, else null. Any other error is thrown: it is a bug, not the folder. */
export async function unreadableFolder(dir: string): Promise<string | null> {
  try {
    await realPath(dir);
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && ACCESS_ERRORS.has(code)) return code;
    throw error;
  }
}

/** Whether `outer` is `inner` or a folder above it, by real path, so a link on either path can't hide it. */
export async function holdsFolder(outer: string, inner: string) {
  let [a, b] = await Promise.all([realPath(outer), realPath(inner)]);
  if (foldCase) [a, b] = [a.toLowerCase(), b.toLowerCase()];
  const relative = path.relative(a, b);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
