// fork: Kinbot's own keys live in `.botapp/keys/`, a folder the isolation wrapper hides whole (docs/design/ISOLATION.md).
// A file hidden by a mount over it shows again when something outside renames a new one over it, and a file made after
// the session started is not hidden at all; in a hidden folder, neither shows.
import { existsSync, lstatSync, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

/** What the gateway keeps in the folder: the session and device-cookie keys, the password hash, the push keys. */
export const APP_KEY_FILES = ["session-secret", "device-secret", "access.json", "push.json"] as const;

export const appKeysDir = (appDir: string) => path.join(appDir, "keys");

/**
 * Written in the folder once the keys an older version kept loose in `.botapp` were moved in. After it, a loose copy is
 * one a bot made (`.botapp` is the bots' to write): it is deleted, never read.
 */
const MOVED_MARK = ".moved-in";

const uid = () => process.getuid?.();

/** Why `dir` can't hold keys as it is, or null: a real folder (not a link), the user's, closed to everyone else. */
function unfit(dir: string, stats: Stats | null, closed: boolean): string | null {
  if (!stats) return `${dir} is missing`;
  if (stats.isSymbolicLink()) return `${dir} is a link`;
  if (!stats.isDirectory()) return `${dir} is not a folder`;
  if (uid() !== undefined && stats.uid !== uid()) return `${dir} belongs to another user`;
  if (closed && (stats.mode & 0o077) !== 0) return `${dir} is open to other users`;
  return null;
}

const lstatOrNull = (file: string) => {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
};

/**
 * Throws unless `.botapp` and its keys' folder are real folders, at the path as written, the user's own, the keys'
 * closed to others. Run before every key write: while the switch was off a bot could put a link there, and the gateway
 * would write the keys where it points, into a folder the bot keeps after the switch goes on.
 */
export function assertAppKeys(appDir: string) {
  const problem =
    unfit(appDir, lstatOrNull(appDir), false) ?? unfit(appKeysDir(appDir), lstatOrNull(appKeysDir(appDir)), true);
  if (problem) throw new Error(`Kinbot's keys' folder can't be trusted: ${problem}. Restart Kinbot to repair it.`);
}

/** Removes what isn't a real folder at `dir` (a link, a file), so a real one can be made there. Says if it did. */
async function clear(dir: string) {
  const stats = await fs.lstat(dir).catch(() => null);
  if (!stats || (stats.isDirectory() && !stats.isSymbolicLink())) return false;
  await fs.rm(dir);
  return true;
}

/**
 * Makes `.botapp` and the keys' folder, and once moves in what an older version kept loose in `.botapp`. Runs before T3
 * can start a wrapped session, since the wrapper hides the folder only when it exists. A link or a file in either place
 * is removed (the gateway would write the keys wherever it points) and the folder starts empty: the password set in the
 * app, the remote-access routes and the push subscriptions are gone, and a warning says so.
 */
export async function prepareAppKeys(appDir: string, warn: (message: string) => void = console.warn) {
  const dir = appKeysDir(appDir);
  let repaired = false;
  if (await clear(appDir)) repaired = true;
  await fs.mkdir(appDir, { recursive: true });
  if (await clear(dir)) repaired = true;
  const fresh = !existsSync(dir);
  await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  await fs.chmod(dir, 0o700);
  assertAppKeys(appDir);
  const mark = path.join(dir, MOVED_MARK);
  // Only an install that never had the folder (or one made before the mark) moves loose keys in. A repaired folder
  // doesn't: what is loose in `.botapp` now came from whoever planted the link.
  const move = !repaired && (fresh || !existsSync(mark));
  for (const name of APP_KEY_FILES) {
    const loose = path.join(appDir, name);
    if (!(await fs.lstat(loose).catch(() => null))) continue;
    if (move && !existsSync(path.join(dir, name)) && (await fs.lstat(loose)).isFile()) {
      await fs.rename(loose, path.join(dir, name));
      continue;
    }
    await fs.rm(loose, { force: true, recursive: true });
    if (!move)
      warn(`[keys] Deleted ${loose}: Kinbot keeps it in ${dir}, so a copy in .botapp was made by something else.`);
  }
  if (repaired)
    warn(
      `[keys] ${appDir} or ${dir} was a link or a file, not a folder; it is now an empty folder. The password set in the app, Tailscale and tunnel routes and push subscriptions are gone. With isolation on and no BOT_PASSWORD, the API stays closed until you run \`kinbot password\`.`,
    );
  await fs.writeFile(mark, "", { mode: 0o600 });
  return dir;
}
