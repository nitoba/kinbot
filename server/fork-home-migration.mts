// `~/.threebot` becomes `~/.kinbot`, once, on the first start of a Kinbot that has the new name.
//
//  1. The folder is renamed (never copied: a rename on one filesystem is atomic and moves nothing), and `~/.threebot`
//     is left behind as a link to it. The link stays for good: T3 Code's projects, Claude's and git's worktree files
//     keep the old path they were made with, and the gateway never rewrites what T3 owns.
//  2. What is Kinbot's own and names the old path is rewritten: the `runtime/current` and `previous` links, `.env`
//     and `profiles.json`.
//  3. The keys' folder (`~/.config/kinbot/keys/<hash of the real path>`) moves to the name the new path has, or the
//     password, the sessions and the push subscriptions would all be lost.
//  4. Claude Code names a transcript folder after the folder it starts in, as the system reports it: the real path.
//     Each folder of `~/.claude/projects` that starts with the old path's name is renamed, so a bot's earlier
//     conversations are still found.
//
// Every step looks at the disk and does only what is missing, so a start that was cut anywhere finishes the next
// time, and a second run changes nothing. It refuses (and says why) when both folders hold data. Rollback is
// described in docs/self-hosting.md.
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { keysRootOf } from "./fork-app-keys.mts";
import { replaceFileSync } from "./fork-safe-write.mts";
import { type EnvSource, type HomeChoice, resolveHome } from "./fork-legacy.mts";

export type MoveOutcome =
  /** Neither folder is there: a new install. */
  | "none"
  /** `~/.threebot` is a link to `~/.kinbot` already. */
  | "done"
  /** Renamed, and the link made. */
  | "moved"
  /** `~/.kinbot` was there and the link wasn't: an earlier run stopped between the two. */
  | "linked"
  /** Both hold data, or something else is in the way. Nothing was changed. */
  | "refused"
  /** The folder can't be renamed (a mount point, another disk): Kinbot keeps using it where it is. */
  | "kept-legacy";

export type MoveResult = { outcome: MoveOutcome; reason?: string };

const lstatOrNull = (file: string) => {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
};

const realOrSelf = (file: string) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

const isEmptyDir = (dir: string) => {
  try {
    return readdirSync(dir).length === 0;
  } catch {
    return false;
  }
};

/** The marker `ensureHome` leaves in the new folder once every step has run. */
export const MIGRATED_MARK = ".migrated-from-threebot";
/**
 * Written inside the old folder before it is renamed, so it is inside the new one after: the proof that a `~/.kinbot` with no
 * `~/.threebot` beside it is a folder a move was cut in the middle of, and not a fresh install (or one whose link the person
 * deleted), which never gets a link. `ensureHome` takes it away when every step has run.
 */
export const MOVING_MARK = ".moving-from-threebot";

/** Why both folders can't be kept, and the two ways out. */
export function refusalMessage(legacy: string, target: string, why: string): string {
  return [
    `${why}`,
    `Kinbot will not choose between them or merge them. Pick one:`,
    `  keep ${target}:   mv ${legacy} ${legacy}.old     (then start Kinbot again)`,
    `  keep ${legacy}:   mv ${target} ${target}.old, then set KINBOT_HOME=${legacy} for Kinbot (the service file, the launcher)`,
  ].join("\n");
}

/** The link `~/.threebot` → `~/.kinbot`: relative where the system allows it, so it survives the home folder moving. */
function makeLink(legacy: string, target: string, platform: NodeJS.Platform) {
  if (platform === "win32") symlinkSync(target, legacy, "junction");
  else symlinkSync(path.relative(path.dirname(legacy), target), legacy, "dir");
}

/** Whether `link` is a link that ends at `target`. */
const linksTo = (link: string, target: string) => {
  const stats = lstatOrNull(link);
  return Boolean(stats?.isSymbolicLink() && realOrSelf(link) === realOrSelf(target));
};

export function moveHome({
  legacy,
  target,
  platform = process.platform,
}: {
  legacy: string;
  target: string;
  platform?: NodeJS.Platform;
}): MoveResult {
  const from = lstatOrNull(legacy);
  const to = lstatOrNull(target);
  if (!from && !to) return { outcome: "none" };
  if (from && linksTo(legacy, target)) return { outcome: "done" };
  if (!from && to) {
    // Only a move that was cut gets its link: a fresh install, or one whose link the person deleted, has none to make.
    if (!lstatOrNull(path.join(target, MOVING_MARK))) return { outcome: "none" };
    if (!to.isDirectory() && !to.isSymbolicLink()) return { outcome: "refused", reason: `${target} isn't a folder.` };
    try {
      makeLink(legacy, target, platform);
    } catch (error) {
      return { outcome: "kept-legacy", reason: `couldn't make the link ${legacy} (${(error as Error).message})` };
    }
    return { outcome: "linked" };
  }
  // The old folder (or a link to somewhere else that holds it) is there.
  if (!from!.isDirectory() && !from!.isSymbolicLink())
    return { outcome: "refused", reason: `${legacy} isn't a folder.` };
  if (to) {
    // A folder the new name has made on its own and nothing was put in: replaced, never merged.
    if (to.isDirectory() && !to.isSymbolicLink() && isEmptyDir(target)) rmdirSync(target);
    else if (from!.isDirectory() && !from!.isSymbolicLink() && isEmptyDir(legacy)) {
      rmdirSync(legacy);
      return moveHome({ legacy, target, platform });
    } else
      return {
        outcome: "refused",
        reason: `Both ${legacy} and ${target} hold data${from!.isSymbolicLink() ? " (the first is a link to another folder)" : ""}.`,
      };
  }
  try {
    writeFileSync(path.join(legacy, MOVING_MARK), `${new Date().toISOString()}\n`);
  } catch (error) {
    return {
      outcome: "kept-legacy",
      reason: `${legacy} can't be written to (${(error as Error).message}), so it stays where it is`,
    };
  }
  try {
    renameSync(legacy, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    rmSync(path.join(legacy, MOVING_MARK), { force: true });
    if (code === "EXDEV" || code === "EBUSY" || code === "EPERM" || code === "EACCES")
      return { outcome: "kept-legacy", reason: `${legacy} can't be renamed (${code}), so it stays where it is` };
    throw error;
  }
  try {
    makeLink(legacy, target, platform);
  } catch (error) {
    renameSync(target, legacy); // no link, no move: the stored paths would not resolve
    rmSync(path.join(legacy, MOVING_MARK), { force: true });
    return { outcome: "kept-legacy", reason: `couldn't make the link ${legacy} (${(error as Error).message})` };
  }
  return { outcome: "moved" };
}

/** An absolute link inside the folder that named the old path now names the new one (swapped in whole, never missing). */
export function rewriteInternalLinks(home: string, oldPath: string, newPath: string): string[] {
  const changed: string[] = [];
  for (const name of ["current", "previous"]) {
    const link = path.join(home, "runtime", name);
    if (!lstatOrNull(link)?.isSymbolicLink()) continue;
    const to = readlinkSync(link);
    if (!path.isAbsolute(to)) continue;
    const rest = path.relative(oldPath, to);
    if (rest.startsWith("..") || path.isAbsolute(rest)) continue;
    const temp = `${link}.${process.pid}.tmp`;
    rmSync(temp, { force: true });
    symlinkSync(path.join(newPath, rest), temp, process.platform === "win32" ? "junction" : undefined);
    renameSync(temp, link);
    changed.push(link);
  }
  return changed;
}

/** Kinbot's own settings files that hold the old path: `.env` and `profiles.json`. A copy of each is kept beside it. */
export function rewriteStoredPaths(home: string, oldPath: string, newPath: string): string[] {
  const changed: string[] = [];
  const escaped = oldPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}(?=$|[/\\\\"'\\s])`, "gm");
  for (const name of [".env", "profiles.json"]) {
    const file = path.join(home, name);
    const stats = lstatOrNull(file);
    if (!stats?.isFile()) continue;
    const text = readFileSync(file, "utf8");
    if (!pattern.test(text)) continue;
    pattern.lastIndex = 0;
    const backup = `${file}.pre-kinbot`;
    if (!lstatOrNull(backup)) replaceFileSync(backup, text, stats.mode & 0o777);
    replaceFileSync(file, text.replace(pattern, newPath), stats.mode & 0o777);
    changed.push(file);
  }
  return changed;
}

const installId = (realHome: string) => createHash("sha256").update(realHome).digest("hex").slice(0, 16);

/**
 * The keys' folder is named after the real path of the data folder. After the move, the path is `~/.kinbot`: the folder
 * of the old path's name is renamed to the new one. Left alone when the new one exists already.
 */
export function moveKeys({
  osHome,
  oldReal,
  newReal,
}: {
  osHome: string;
  oldReal: string;
  newReal: string;
}): "moved" | "none" | "both" {
  if (oldReal === newReal) return "none";
  const root = keysRootOf(osHome);
  const from = path.join(root, installId(oldReal));
  const to = path.join(root, installId(newReal));
  if (!lstatOrNull(from)?.isDirectory()) return "none";
  if (lstatOrNull(to)) return "both";
  renameSync(from, to);
  return "moved";
}

/** Claude Code's name for a folder it starts in: every character but a letter or a digit is `-`. */
export const claudeFolderName = (cwd: string) => cwd.replace(/[^A-Za-z0-9]/g, "-");

/**
 * The transcript folders (`<claude>/projects/<name of the folder it started in>`) of the data folder and of what is in it take
 * the new path's name, so `--resume` still finds them. A name that is taken is left alone. Only the exact name of the folder, or
 * that name and then a path that really is in it (`children` are its entries): another folder whose name merely starts the same
 * way (`~/.threebot-bak`, `~/.threebot.old`) is not Kinbot's. Where the encoding can't tell two folders apart (a child `bak` of the data
 * folder and a sibling `~/.threebot-bak` both encode to `…-threebot-bak`), nothing is moved: it is reported in `ambiguous`.
 */
export function moveClaudeTranscripts({
  claudeDir,
  oldReal,
  newReal,
  children,
  siblings,
}: {
  claudeDir: string;
  oldReal: string;
  newReal: string;
  /** The names in the data folder (its real entries): a transcript folder is only moved when its path goes through one. */
  children: string[];
  /** The names beside the data folder (the entries of the user's home): one whose encoding starts a name is a possible owner of it. */
  siblings: string[];
}): { moved: string[]; skipped: string[]; ambiguous: string[] } {
  const moved: string[] = [];
  const skipped: string[] = [];
  const ambiguous: string[] = [];
  const projects = path.join(claudeDir, "projects");
  const oldName = claudeFolderName(oldReal);
  const newName = claudeFolderName(newReal);
  if (oldName === newName) return { moved, skipped, ambiguous };
  let names: string[];
  try {
    names = readdirSync(projects);
  } catch {
    return { moved, skipped, ambiguous };
  }
  const parent = path.dirname(oldReal);
  const neighbours = siblings
    .filter((name) => name !== path.basename(oldReal) && name !== path.basename(newReal))
    .map((name) => claudeFolderName(path.join(parent, name)));
  const claimed = (name: string) => neighbours.some((other) => name === other || name.startsWith(`${other}-`));
  const roots = children.map((child) => `${oldName}-${claudeFolderName(child)}`);
  const inside = (name: string) =>
    name === oldName || roots.some((root) => name === root || name.startsWith(`${root}-`));
  for (const name of names) {
    if (!inside(name)) continue;
    if (name !== oldName && claimed(name)) {
      ambiguous.push(name);
      continue;
    }
    const to = newName + name.slice(oldName.length);
    if (lstatOrNull(path.join(projects, to))) {
      skipped.push(name);
      continue;
    }
    renameSync(path.join(projects, name), path.join(projects, to));
    moved.push(name);
  }
  return { moved, skipped, ambiguous };
}

export type HomeResult = {
  /** The folder Kinbot's data is in now. */
  home: string;
  outcome: MoveOutcome | "custom";
  /** Set when the move was refused: say it and stop. */
  refusal?: string;
  /** What was done, for the log. */
  notes: string[];
  /** The legacy settings that named the home folder. */
  usedLegacyHomeEnv: boolean;
};

export type EnsureHomeOptions = {
  env?: EnvSource & NodeJS.ProcessEnv;
  osHome?: string;
  platform?: NodeJS.Platform;
  /** Where Claude Code keeps its transcripts (CLAUDE_CONFIG_DIR, else `~/.claude`). */
  claudeDir?: string;
  /** Whether to write the new folder into `env.KINBOT_HOME` (the default). */
  setEnv?: boolean;
};

/**
 * Finds the data folder and, for the default one, moves `~/.threebot` to `~/.kinbot` when that is still to do. Cheap
 * when nothing is: a few `lstat` calls. Throws nothing for a refusal; the caller prints `refusal` and stops.
 */
export function ensureHome(options: EnsureHomeOptions = {}): HomeResult {
  const env = options.env ?? process.env;
  const osHome = options.osHome ?? homedir();
  const platform = options.platform ?? process.platform;
  const choice: HomeChoice = resolveHome(env, osHome);
  const finish = (result: HomeResult) => {
    if (options.setEnv ?? true) env.KINBOT_HOME = result.home;
    return result;
  };
  const base = { notes: [] as string[], usedLegacyHomeEnv: choice.fromLegacyEnv };
  if (!choice.isDefault) return finish({ ...base, home: choice.home, outcome: "custom" });

  const { legacy, target } = choice;
  const oldReal = path.join(realOrSelf(osHome), path.basename(legacy));
  const moved = moveHome({ legacy, target, platform });
  const notes = base.notes;
  if (moved.outcome === "refused")
    return finish({
      ...base,
      home: existsSync(target) ? target : legacy,
      outcome: "refused",
      refusal: refusalMessage(legacy, target, moved.reason ?? "Kinbot's folder can't be moved."),
    });
  if (moved.outcome === "kept-legacy") {
    notes.push(`Kinbot keeps using ${legacy}: ${moved.reason}.`);
    return finish({ ...base, home: legacy, outcome: "kept-legacy" });
  }
  if (moved.outcome === "none") return finish({ ...base, home: target, outcome: "none" });
  if (moved.outcome === "moved") notes.push(`Moved ${legacy} to ${target}, and left ${legacy} as a link to it.`);
  if (moved.outcome === "linked") notes.push(`${legacy} is now a link to ${target}.`);

  const mark = path.join(target, MIGRATED_MARK);
  if (!existsSync(mark)) {
    const newReal = realOrSelf(target);
    for (const file of rewriteInternalLinks(target, legacy, target)) notes.push(`Pointed ${file} at ${target}.`);
    for (const file of rewriteStoredPaths(target, legacy, target))
      notes.push(`${file} named ${legacy}; now it names ${target} (a copy is beside it, ending in .pre-kinbot).`);
    const keys = moveKeys({ osHome, oldReal, newReal });
    if (keys === "moved")
      notes.push("Moved the keys' folder (password, sessions, push subscriptions) to the new folder's name.");
    if (keys === "both")
      notes.push(`The keys' folder for ${target} already exists, so the one for ${legacy} was left where it is.`);
    const claudeDir = options.claudeDir ?? (env.CLAUDE_CONFIG_DIR?.trim() || path.join(osHome, ".claude"));
    const transcripts = moveClaudeTranscripts({
      claudeDir,
      oldReal,
      newReal,
      children: readdirSync(target),
      siblings: readdirSync(path.dirname(target)),
    });
    if (transcripts.moved.length)
      notes.push(`Renamed ${transcripts.moved.length} Claude transcript folder(s) to the new path's name.`);
    if (transcripts.ambiguous.length)
      notes.push(
        `${transcripts.ambiguous.length} Claude transcript folder(s) could belong to a folder beside ${target} as well, so they were not renamed.`,
      );
    if (transcripts.skipped.length)
      notes.push(`${transcripts.skipped.length} Claude transcript folder(s) kept their old name: the new one exists.`);
    mkdirSync(target, { recursive: true });
    rmSync(path.join(target, MOVING_MARK), { force: true }); // the move is over: from now on a missing link is the person's doing
    writeFileSync(
      mark,
      JSON.stringify(
        {
          at: new Date().toISOString(),
          from: legacy,
          to: target,
          steps: ["rename", "link", "links", "paths", "keys", "claude"],
        },
        null,
        2,
      ) + "\n",
    );
  }
  return finish({ ...base, home: target, outcome: moved.outcome });
}

/**
 * `~/.threebot` when it is the link the move left, for the isolation wrapper to keep an eye on (it stays; T3's projects
 * name it). Undefined where there is none.
 */
export function legacyHomeLinkOf(osHome: string, home: string): string | undefined {
  const link = path.join(osHome, ".threebot");
  return lstatOrNull(link)?.isSymbolicLink() && realOrSelf(link) === realOrSelf(home) ? link : undefined;
}
