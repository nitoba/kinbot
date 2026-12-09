// fork (#144): the automatic update's state (`auto-update.json`) and its lock live in the keys' folder
// (`~/.config/kinbot/keys/<install>/`, fork-app-keys.mts), which the isolation wrapper hides whole. In `.botapp` a bot
// could turn the automatic update off, skip a release, fake a pending one, or keep touching the lock so every write waited.
//
// An older version kept the file in `.botapp`. It is copied in once and never read again by this version. The copy in
// `.botapp` is left where it is: a rollback, or the updater putting an older version back by itself, starts a gateway
// that still reads it there, and with it gone that gateway would find the automatic update off.
import { randomBytes } from "node:crypto";
import { constants, existsSync, promises as fs } from "node:fs";
import path from "node:path";
import { createAutoUpdateStore, type AutoUpdateState, type AutoUpdateStore } from "./auto-update.mts";

export const AUTO_UPDATE_FILE = "auto-update.json";

const READ_NO_LINK = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
const isText = (value: unknown) => typeof value === "string";
const isObject = (value: unknown) => !!value && typeof value === "object" && !Array.isArray(value);

/** Only the fields `AutoUpdateState` has, each of the right shape: the old file sat where a bot could write it. */
function sanitize(raw: Record<string, unknown>): AutoUpdateState {
  const state: AutoUpdateState = { auto: raw.auto === true };
  if (Array.isArray(raw.skip)) state.skip = raw.skip.filter(isText);
  if (isText(raw.gaveUp)) state.gaveUp = raw.gaveUp as string;
  for (const key of ["pending", "waiting", "notice", "deferred"] as const)
    if (isObject(raw[key])) (state as unknown as Record<string, unknown>)[key] = raw[key];
  return state;
}

/**
 * Copies `oldFile` to `newFile` once. Safe to run again, and from two processes at once (the gateway and the CLI): the
 * copy is written beside `newFile` and linked into place, which fails when `newFile` is already there. Resolves:
 *   - "none": there is no old file, nothing to copy;
 *   - "already-moved": `newFile` exists, the old file is never read;
 *   - "unreadable": the old file is a link, not a file, too big or not a JSON object; nothing is written, the next
 *     start looks again, and the store starts from its default until then;
 *   - "moved": the copy is in place.
 */
export async function migrateAutoUpdate({
  oldFile,
  newFile,
  beforeWrite = () => {},
  warn = () => {},
}: {
  oldFile: string;
  newFile: string;
  /** Run before the write: it throws when the keys' folder is no longer the real, closed one (`assertAppKeys`). */
  beforeWrite?: () => void;
  warn?: (message: string) => void;
}): Promise<"none" | "already-moved" | "unreadable" | "moved"> {
  if (
    await fs.lstat(newFile).then(
      () => true,
      () => false,
    )
  )
    return "already-moved";
  if (
    !(await fs.lstat(oldFile).then(
      () => true,
      () => false,
    ))
  )
    return "none";
  let state: AutoUpdateState;
  try {
    const handle = await fs.open(oldFile, READ_NO_LINK);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 1 << 20) throw new Error("not a regular file of a sensible size");
      const parsed: unknown = JSON.parse(await handle.readFile("utf8"));
      if (!isObject(parsed)) throw new Error("not a JSON object");
      state = sanitize(parsed as Record<string, unknown>);
    } finally {
      await handle.close();
    }
  } catch (error) {
    warn(
      `[auto-update] Couldn't read ${oldFile} (${(error as Error)?.message ?? error}), so the automatic update starts from its default.`,
    );
    return "unreadable";
  }
  const temporary = `${newFile}.${process.pid}.${randomBytes(4).toString("hex")}.migrating`;
  try {
    beforeWrite();
    await fs.writeFile(temporary, JSON.stringify(state, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await fs.link(temporary, newFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return "already-moved";
    throw error;
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
  return "moved";
}

/** The automatic update's store, in the keys' folder, with an older version's state copied in first. */
export async function openAutoUpdateStore({
  keysDir,
  appDir,
  beforeWrite,
  warn,
}: {
  keysDir: string;
  appDir: string;
  beforeWrite?: () => void;
  warn?: (message: string) => void;
}): Promise<AutoUpdateStore> {
  const file = path.join(keysDir, AUTO_UPDATE_FILE);
  await migrateAutoUpdate({ oldFile: path.join(appDir, AUTO_UPDATE_FILE), newFile: file, beforeWrite, warn });
  return createAutoUpdateStore(file, { beforeWrite });
}

/**
 * `kinbot rollback` may start a version from before the move, which reads `.botapp/auto-update.json`. When that copy is
 * there, the version left is skipped in it too, or that gateway would install it again at its next check.
 */
export async function skipInLegacyCopy(appDir: string, version: string) {
  const legacy = path.join(appDir, AUTO_UPDATE_FILE);
  if (existsSync(legacy)) await createAutoUpdateStore(legacy).skip(version);
}
