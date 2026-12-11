// (#161) A link a bot could swap stops isolation from going on (app-keys.mts `isolationTrustProblem`, isolation.mts
// `linkedSecret`). Following it isn't safe: the link itself sits in a folder a bot writes, so the bot could point it
// elsewhere later. What is offered instead is the one change that makes it work, as a command the person can copy.
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { CLI_NAME } from "../shared/brand.mts";

/** A word the shell reads as it is written. */
export const shellWord = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const inside = (outer: string, inner: string) => {
  const relative = path.relative(outer, inner);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

/** An error that carries the exact change that fixes it, for the page to show with a Copy button. */
export type FixableError = Error & { fix?: string };

export const withFix = (message: string, fix: string | null): FixableError =>
  Object.assign(new Error(message), fix ? { fix } : {});

/** The `fix` an error carries, if it carries one. */
export const fixOf = (error: unknown): string | null =>
  typeof (error as FixableError | null)?.fix === "string" ? (error as FixableError).fix! : null;

/**
 * The command that makes `link` stop being a link a bot could swap, or null when there is none to suggest. On the way to
 * KINBOT_HOME the service is pointed at the real folder (its keys stay: their folder is named after the real path). Anywhere
 * else the real folder or file is moved to where Kinbot reads it, and a link is left at the old place, so a dotfiles
 * repository still finds it there.
 */
export function linkFix(
  link: string,
  { kinbotHome, file = false }: { kinbotHome: string; file?: boolean },
): string | null {
  let target: string;
  try {
    target = realpathSync(link);
  } catch {
    if (file) return null; // a link to nothing (a disk that isn't there?): nothing safe to say about a file
    // A link to nothing: an empty folder in its place is all that was there.
    return lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()
      ? `rm ${shellWord(link)} && mkdir -m 700 ${shellWord(link)}`
      : null;
  }
  if (inside(path.resolve(link), path.resolve(kinbotHome))) {
    let real: string;
    try {
      real = realpathSync(kinbotHome);
    } catch {
      return null;
    }
    return `KINBOT_HOME=${shellWord(real)} ${CLI_NAME} service install && ${CLI_NAME} service restart`;
  }
  if (!lstatSync(link).isSymbolicLink()) return null; // a file where a folder goes: nothing safe to say in one line
  // Moving it into a folder inside itself can't work.
  if (inside(target, path.dirname(path.resolve(link)))) return null;
  return `rm ${shellWord(link)} && ${moveInto(target, link)} && ln -s ${shellWord(link)} ${shellWord(target)}`;
}

/**
 * `mv` that never puts `from` inside `to`: between the `rm` and the `mv` another program may make `to` again (a desktop
 * session makes `~/.config` all the time), and a plain `mv` would then nest the folder one level down. GNU `mv -T` replaces
 * an empty one and stops at a full one; elsewhere the move only runs while nothing is there.
 */
const moveInto = (from: string, to: string) =>
  process.platform === "linux"
    ? `mv -T ${shellWord(from)} ${shellWord(to)}`
    : `[ ! -e ${shellWord(to)} ] && mv ${shellWord(from)} ${shellWord(to)}`;

/**
 * (#175) The command for a database kept as a link, or null. SQLite keeps its `-wal` (the last writes), `-shm` and
 * `-journal` beside the file the link leads to, so they move with it, with the service stopped so nothing opens it on the
 * way. The link goes last, replaced by a whole file in one step, so a move cut halfway never leaves half a database where
 * Kinbot opens it. Each step runs only if the one before worked: run again after a cut, it stops at the first one that did,
 * and every file is still in one of the two places. With no service to stop, nothing moves.
 */
export function databaseLinkFix(link: string): string | null {
  let target: string;
  try {
    target = realpathSync(link);
  } catch {
    return null;
  }
  if (!lstatSync(link).isSymbolicLink() || !lstatSync(target).isFile()) return null;
  const companions = ["-journal", "-wal", "-shm"].map(
    (suffix) =>
      `{ [ ! -e ${shellWord(target + suffix)} ] || mv -f ${shellWord(target + suffix)} ${shellWord(link + suffix)}; }`,
  );
  return [
    `${CLI_NAME} service stop`,
    `[ -L ${shellWord(link)} ]`,
    `mv ${shellWord(target)} ${shellWord(`${link}.moving`)}`,
    ...companions,
    `mv -f ${shellWord(`${link}.moving`)} ${shellWord(link)}`,
    `ln -s ${shellWord(link)} ${shellWord(target)}`,
    `${CLI_NAME} service start`,
  ].join(" && ");
}
