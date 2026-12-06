// fork: Kinbot's own keys live outside every folder a bot can write: in `<config>/kinbot/keys/<install>/`
// (`$XDG_CONFIG_HOME`, else `~/.config`). The isolation wrapper makes the config folder read-only (a bind mount: it
// can't be renamed or swapped from inside) and hides `kinbot/keys` whole (docs/design/ISOLATION.md). In `.botapp`, under
// the bots' folder, a bot could put a link where the gateway writes a file, or swap a folder above the keys for its own.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** What the gateway keeps in the folder: the session and device-cookie keys, the password hash, the push keys. */
export const APP_KEY_FILES = ["session-secret", "device-secret", "access.json", "push.json"] as const;

/** Written in the folder once the keys an older version kept in `.botapp` were moved in. After it they never are. */
const MOVED_MARK = ".moved-in";

/** The folder the user's tools keep their settings in: `$XDG_CONFIG_HOME` when it is an absolute path, else `~/.config`. */
export function configHome(env: NodeJS.ProcessEnv = process.env, home: string = homedir()) {
  const xdg = env.XDG_CONFIG_HOME;
  return xdg && path.isAbsolute(xdg) ? xdg : path.join(home, ".config");
}

/** Where every install's keys are: the wrapper hides this folder whole. */
export const keysRootOf = (configDir: string) => path.join(configDir, "kinbot", "keys");

/** `file` with every link resolved; a part that isn't there yet is kept as written after the nearest one that is. */
function real(file: string): string {
  const resolved = path.resolve(file);
  try {
    return realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    return parent === resolved ? resolved : path.join(real(parent), path.basename(resolved));
  }
}

/**
 * One install's keys' folder, as a canonical path: the config folder with its links resolved (a dotfiles setup), and a
 * name from THREEBOT_HOME's canonical path, so two profiles or data folders never share keys and the gateway and the
 * CLI land on the same folder however THREEBOT_HOME is spelled.
 */
export function appKeysDir(configDir: string, threebotHome: string) {
  const install = createHash("sha256").update(real(threebotHome)).digest("hex").slice(0, 16);
  return path.join(keysRootOf(real(configDir)), install);
}

const uid = () => process.getuid?.();

const lstatOrNull = (file: string) => {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
};

const chownHint = (dir: string) =>
  `${dir} belongs to another user (a command run with sudo?). Run \`sudo chown -R "$USER" ${dir}\`, then start Kinbot again.`;

/**
 * Throws unless `dir` (from `appKeysDir`) is still a real folder at that very path, no link anywhere on it, the user's
 * own and closed to everyone else. Run before every key write.
 */
export function assertAppKeys(dir: string) {
  const stats = lstatOrNull(dir);
  const problem = !stats
    ? `${dir} is missing`
    : !stats.isDirectory()
      ? `${dir} is not a folder`
      : real(dir) !== dir
        ? `a folder on the way to ${dir} became a link`
        : uid() !== undefined && stats.uid !== uid()
          ? chownHint(dir)
          : uid() !== undefined && (stats.mode & 0o077) !== 0 // POSIX only: Windows has no such mode bits
            ? `${dir} is open to other users`
            : null;
  if (problem) throw new Error(`Kinbot's keys' folder can't be trusted: ${problem}`);
}

/**
 * Makes the keys' folder, each part of it from the config folder down a real folder (a link or a file there is
 * removed, never followed, and a warning says the keys start over), the user's, closed to others. Then, once, moves in
 * the keys an older version kept in `.botapp/keys` or loose in `.botapp`, and deletes what is left there. Runs before
 * T3 can start a wrapped session: the wrapper refuses to start while the folder is missing.
 */
export async function prepareAppKeys(
  { configDir, threebotHome, appDir }: { configDir: string; threebotHome: string; appDir: string },
  warn: (message: string) => void = console.warn,
) {
  await fs.mkdir(configDir, { recursive: true });
  const dir = appKeysDir(configDir, threebotHome);
  let repaired = false;
  for (const part of [path.dirname(path.dirname(dir)), path.dirname(dir), dir]) {
    const stats = await fs.lstat(part).catch(() => null);
    if (stats && !stats.isDirectory()) {
      await fs.rm(part);
      repaired = true;
    }
    if (!stats?.isDirectory()) await fs.mkdir(part, { mode: 0o700 });
    const owner = (await fs.lstat(part)).uid;
    if (uid() !== undefined && owner !== uid())
      throw new Error(`Kinbot's keys' folder can't be used: ${chownHint(part)}`);
    await fs.chmod(part, 0o700);
  }
  assertAppKeys(dir);
  const mark = path.join(dir, MOVED_MARK);
  const moving = !existsSync(mark);
  // A repaired folder takes nothing in: whoever put the link there may have put keys in `.botapp` too.
  if (moving && !repaired) await moveOldKeys(appDir, dir, warn);
  if (moving) await fs.writeFile(mark, "", { mode: 0o600 });
  await removeOldKeys(appDir, moving ? () => {} : warn);
  if (repaired)
    warn(
      `[keys] A link or a file stood where ${dir} goes; it is now an empty folder. The password set in the app, Tailscale and tunnel routes and push subscriptions are gone. With isolation on and no BOT_PASSWORD, the API stays closed until you run \`kinbot password\`.`,
    );
  return dir;
}

async function moveOldKeys(appDir: string, dir: string, warn: (message: string) => void) {
  // `.botapp/keys` first, then loose in `.botapp`. The old folder must be a real one: a link points where its maker chose.
  const oldDir = (await fs.lstat(path.join(appDir, "keys")).catch(() => null))?.isDirectory();
  for (const name of APP_KEY_FILES) {
    const places = [...(oldDir ? [path.join(appDir, "keys", name)] : []), path.join(appDir, name)];
    for (const from of places) {
      const stats = await fs.lstat(from).catch(() => null);
      if (!stats?.isFile()) continue;
      // Copied, not renamed: the config folder may be on another disk than the bots' one.
      await fs.writeFile(path.join(dir, name), await fs.readFile(from), { mode: 0o600, flag: "wx" }).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
      warn(`[keys] Moved ${from} to ${dir}.`);
      break;
    }
  }
}

/** Deletes the keys an older version kept in `.botapp`: moved in once, never read again. A link there is removed, not followed. */
async function removeOldKeys(appDir: string, warn: (message: string) => void) {
  for (const old of [path.join(appDir, "keys"), ...APP_KEY_FILES.map((name) => path.join(appDir, name))]) {
    if (!(await fs.lstat(old).catch(() => null))) continue;
    await fs.rm(old, { force: true, recursive: true });
    warn(`[keys] Deleted ${old}: Kinbot keeps its keys outside the bots' folder now.`);
  }
}
