// Kinbot's own keys live outside every folder a bot can write: in `$HOME/.config/kinbot/keys/<install>/`, always
// that literal path (never `$XDG_CONFIG_HOME`, which the CLI's shell sets and systemd doesn't). The isolation wrapper
// makes `~/.config` read-only (a bind mount: it can't be renamed or swapped from inside) and hides `kinbot/keys` whole
// (docs/design/ISOLATION.md). In `.botapp`, under the bots' folder, a bot could put a link where the gateway writes a
// file, or swap a folder above the keys for its own. A link on the way that a bot could swap (`~/.config` itself, or
// KINBOT_HOME, whose real path names the install) is refused while bots are isolated.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { copyKeys, findOwnKeys, recordStartedEmpty } from "./keys-kept.mts";
import { linkFix, withFix, type FixableError } from "./link-fix.mts";
import { swappableLink, openNoLink } from "./safe-write.mts";

/** What the gateway keeps in the folder: the session and device-cookie keys, the password hash, the push keys. */
export const APP_KEY_FILES = [
  "session-secret",
  "device-secret",
  "access.json",
  "push.json",
  // The approval rules (#62) and what the gateway answered with them: a bot must not be able to take its own "Never" away.
  "approval-rules.json",
  "approval-decisions.json",
  // The bots the owner lets use Podman and Docker (#168): a bot must not be able to put itself there.
  "container-access.json",
  // What the owner accepted that a repository in a bot's folder runs (#279): a bot must not be able to accept its own.
  "accepted-repo-runs.json",
  // Each bot's model and app approval (#197): a bot must not be able to have its own apps approved.
  "bot-settings.json",
  "bot-approval-notice.json",
  // Where each bot lives in T3 (#237): which conversations its level, rules and connectors reach.
  "bot-homes.json",
  // The room router's provider and key (#125), sealed with the vault's key: no bot may read them.
  "router.json",
  // The OpenAI-compatible transcription service (#75): its address, model and key, sealed with the vault's key.
  "voice-service.json",
  // Where the T3 tools relay finds the gateway, and its key (`t3-tools-relay.mts`); new at every start.
  "t3-tools.json",
] as const;

/**
 * What a version from before the keys' folder kept loose in `.botapp` and may be taken in, once, while bots aren't
 * isolated. The secrets never are: a new one only signs everyone in again.
 */
const LEGACY_KEY_FILES = ["access.json", "push.json"] as const;

/** Written in the folder once the keys an older version kept in `.botapp` were taken in. After it they never are. */
const MOVED_MARK = ".moved-in";

/** Where every install's keys are, under the user's home: the wrapper hides this folder whole. */
export const keysRootOf = (home: string) => path.join(home, ".config", "kinbot", "keys");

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
 * One install's keys' folder: under `home` as written, and a name from KINBOT_HOME's canonical path, so two profiles
 * or data folders never share keys and the gateway and the CLI land on the same folder however KINBOT_HOME is spelled.
 */
export function appKeysDir(home: string, kinbotHome: string) {
  const install = createHash("sha256").update(real(kinbotHome)).digest("hex").slice(0, 16);
  return path.join(keysRootOf(home), install);
}

/**
 * Why the files the gateway trusts can't be trusted while bots are isolated, or null. A link a bot could swap on the
 * way to KINBOT_HOME would hand the gateway the bot's own `.env` and isolation state; one on the way to the keys, a
 * keys' folder of the bot's choosing.
 */
export function isolationTrustProblem(home: string, kinbotHome: string): string | null {
  return isolationTrustError(home, kinbotHome)?.message ?? null;
}

/** `isolationTrustProblem` as an error, with the command that fixes it (`fix`, #161) when there is one. */
export function isolationTrustError(home: string, kinbotHome: string): FixableError | null {
  for (const [what, file, fix] of [
    ["KINBOT_HOME", kinbotHome, "point KINBOT_HOME at the real folder"],
    ["the keys' folder", keysRootOf(home), "~/.config and kinbot/ inside it must be real folders"],
  ] as const) {
    const link = swappableLink(file);
    if (link)
      return withFix(
        `${link} is a link (or not a folder) on the way to ${what}, and a bot could swap it for its own. While bots are isolated, ${fix}.`,
        linkFix(link, { kinbotHome }),
      );
  }
  return null;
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
 * Throws unless `dir` (from `appKeysDir`) is still a real folder at that very path, no link on it below `~/.config`
 * (none a bot could swap anywhere on it while bots are `isolated`), the user's own and closed to everyone else. Run
 * before every key write.
 */
export function assertAppKeys(dir: string, { isolated = false } = {}) {
  const stats = lstatOrNull(dir);
  const linked = isolated
    ? swappableLink(dir)
    : [path.dirname(path.dirname(dir)), path.dirname(dir)].find((part) => !lstatOrNull(part)?.isDirectory());
  const problem = !stats
    ? `${dir} is missing`
    : !stats.isDirectory()
      ? `${dir} is not a folder`
      : linked
        ? `${linked}, on the way to ${dir}, became a link`
        : uid() !== undefined && stats.uid !== uid()
          ? chownHint(dir)
          : uid() !== undefined && (stats.mode & 0o077) !== 0 // POSIX only: Windows has no such mode bits
            ? `${dir} is open to other users`
            : null;
  if (problem) throw new Error(`Kinbot's keys' folder can't be trusted: ${problem}`);
}

/**
 * Makes the keys' folder, each part of it below `~/.config` a real folder, the user's, closed to others. With bots
 * `isolated`, a link a bot could swap on the way (`isolationTrustProblem`) fails it. Without, a link or a file in
 * `kinbot`, `kinbot/keys` or the install's place is removed, never followed; what the link led to is copied in first, and
 * what couldn't be is written down for Health (#162, keys-kept.mts). A new install's folder for data that isn't new (the
 * data folder moved) takes the old install's keys, the folder whose vault key opens this vault (`ownVault`).
 * Then, once per folder and only while bots aren't isolated (they could write anything then anyway), takes in the
 * password and push keys a version from before kept loose in `.botapp`; everything an older version left there is
 * deleted, never read while bots are isolated. Runs before T3 can start a wrapped session: the wrapper refuses to
 * start while the folder is missing.
 */
export async function prepareAppKeys(
  {
    home,
    kinbotHome,
    appDir,
    isolated,
    ownVault,
  }: {
    home: string;
    kinbotHome: string;
    appDir: string;
    isolated: boolean;
    /** Whether the vault key in another install's folder opens this data's vault. Without it, a moved folder starts empty. */
    ownVault?: (otherDir: string) => boolean;
  },
  warn: (message: string) => void = console.warn,
) {
  const problem = isolated ? isolationTrustError(home, kinbotHome) : null;
  if (problem) throw problem;
  const dir = appKeysDir(home, kinbotHome);
  await fs.mkdir(path.join(home, ".config"), { recursive: true });
  // Other installs had a keys' folder before this one: a new folder here is a data folder that moved, not a first start.
  const othersBefore = (await fs.readdir(keysRootOf(home)).catch(() => [] as string[])).some(
    (name) => name !== path.basename(dir),
  );
  let repaired: { from: string | null; copied: string[]; skipped: string[] } | null = null;
  let fresh = false;
  for (const part of [path.dirname(path.dirname(dir)), path.dirname(dir), dir]) {
    const stats = await fs.lstat(part).catch(() => null);
    let from: string | null = null;
    if (stats && !stats.isDirectory()) {
      // Only while bots aren't isolated is a link here the person's own: then what it leads to is theirs, and kept.
      if (!isolated && stats.isSymbolicLink()) from = await fs.realpath(part).catch(() => null);
      if (from && !(await fs.stat(from).catch(() => null))?.isDirectory()) from = null;
      await fs.rm(part);
      repaired ??= { from, copied: [], skipped: [] };
    }
    if (!stats?.isDirectory()) {
      await fs.mkdir(part, { mode: 0o700 });
      if (part === dir) fresh = true;
      if (from) {
        const { copied, skipped } = await copyKeys(from, part);
        repaired!.copied.push(...copied);
        repaired!.skipped.push(...skipped);
        if (part === dir) fresh = false;
      }
    }
    const owner = (await fs.lstat(part)).uid;
    if (uid() !== undefined && owner !== uid())
      throw new Error(`Kinbot's keys' folder can't be used: ${chownHint(part)}`);
    await fs.chmod(part, 0o700);
  }
  assertAppKeys(dir, { isolated });
  if (!repaired && fresh && othersBefore && existsSync(path.join(appDir, "kinbot.db")))
    await keepMovedKeys(dir, ownVault, warn);
  if (repaired && fresh) repaired.from = null; // the install's own folder wasn't among what the link held
  const mark = path.join(dir, MOVED_MARK);
  const moving = !existsSync(mark);
  // A repaired folder takes nothing in: whoever put the link there may have put keys in `.botapp` too.
  const taken = moving && !repaired && !isolated ? await takeLegacyKeys(appDir, dir, warn) : [];
  if (moving) await fs.writeFile(mark, "", { mode: 0o600 });
  await removeOldKeys(appDir, taken, isolated, warn);
  if (repaired) await keptFromLink(dir, repaired, warn);
  return dir;
}

/** After a link was replaced: says what was kept, and writes down what wasn't. */
async function keptFromLink(
  dir: string,
  { from, copied, skipped }: { from: string | null; copied: string[]; skipped: string[] },
  warn: (message: string) => void,
) {
  if (from && copied.length)
    warn(`[keys] A link stood on the way to ${dir}; it is a real folder now, with a copy of what ${from} held.`);
  if (from && !skipped.length) return;
  const lost = from ? skipped : ["*"];
  await recordStartedEmpty(dir, { why: "repaired", lost, ...(from ? { from } : {}) });
  warn(
    from
      ? `[keys] A link stood on the way to ${dir}; it is a real folder now. These couldn't be copied from ${from}: ${skipped.join(", ")}.`
      : `[keys] A link or a file stood where ${dir} goes; it is now an empty folder. The password set in the app, Tailscale and tunnel routes and push subscriptions are gone. Health says so.`,
  );
}

/** A data folder that moved: its old install's keys, proved by the vault, are copied in; else Health says they are gone. */
async function keepMovedKeys(
  dir: string,
  ownVault: ((otherDir: string) => boolean) | undefined,
  warn: (message: string) => void,
) {
  const own = ownVault ? await findOwnKeys(dir, ownVault) : null;
  if (own) {
    const { skipped } = await copyKeys(own, dir);
    warn(`[keys] This data folder moved; its keys were in ${own} and are copied to ${dir}. The old folder is kept.`);
    if (skipped.length) await recordStartedEmpty(dir, { why: "moved", lost: skipped, from: own });
    return;
  }
  await recordStartedEmpty(dir, { why: "moved", lost: ["*"] });
  warn(
    `[keys] This data folder isn't new, but its keys' folder ${dir} is: the data folder moved, and no other keys' folder opens its vault. Health says what that means.`,
  );
}

/** Copies (the config folder may be on another disk) the legacy keys loose in `.botapp` into `dir`; returns their paths. */
async function takeLegacyKeys(appDir: string, dir: string, warn: (message: string) => void) {
  const taken: string[] = [];
  for (const name of LEGACY_KEY_FILES) {
    const from = path.join(appDir, name);
    const handle = await openNoLink(from).catch(() => null);
    if (!handle) continue;
    try {
      if (!(await handle.stat()).isFile()) continue;
      const content = await handle.readFile();
      await fs.writeFile(path.join(dir, name), content, { mode: 0o600, flag: "wx" }).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
    } finally {
      await handle.close();
    }
    taken.push(from);
    warn(`[keys] Moved ${from} to ${dir}.`);
  }
  return taken;
}

/** Deletes the keys an older version kept in `.botapp`. A link there is removed, not followed. */
async function removeOldKeys(appDir: string, taken: string[], isolated: boolean, warn: (message: string) => void) {
  for (const old of [path.join(appDir, "keys"), ...APP_KEY_FILES.map((name) => path.join(appDir, name))]) {
    if (!(await fs.lstat(old).catch(() => null))) continue;
    await fs.rm(old, { force: true, recursive: true });
    if (!taken.includes(old))
      warn(
        `[keys] Deleted ${old}${isolated ? " without reading it: bots are isolated, so a bot may have put it there" : ""}. Kinbot keeps its keys in ~/.config/kinbot/keys now.`,
      );
  }
}
