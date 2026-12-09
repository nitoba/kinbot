// The systemd side of `kinbot import-threebot` (fork-import-threebot.mts): the old Kinbot's unit, `threebot.service`, becomes
// `kinbot.service` on Bun, with the owner's own `Environment=` lines and drop-ins; the owner's other units that name the old one
// are shown, copied and pointed at the new one. Linux only: that is where the old Kinbot ran as a service for this owner.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseEnvironmentLine, ownerEnvironment } from "./fork-unit-env.mts";
import { BEFORE_OLD_PATH, copyFile, isInside, lstatOrNull, replacePathInText } from "./fork-import-home.mts";
import { replaceFileSync } from "./fork-safe-write.mts";
import { serviceSpec, systemdUnit } from "./service.mts";

/** The name the old Kinbot's unit had. */
export const OLD_UNIT = "threebot.service";
export const NEW_UNIT = "kinbot.service";

/**
 * The folder systemd reads user units from, for the user whose HOME it is: `$XDG_CONFIG_HOME` only when that is inside that HOME, else
 * `~/.config`. A shell that swapped HOME and kept the real user's XDG_CONFIG_HOME (a test, `HOME=/tmp/x kinbot …`) never reaches the
 * real user's units.
 */
export function userUnitDir(osHome: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME;
  const config = xdg && path.isAbsolute(xdg) && isInside(osHome, xdg) ? xdg : path.join(osHome, ".config");
  return path.join(config, "systemd", "user");
}

const readTextOrNull = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** The old unit as a file of its own (an alias link, or nothing, is not one). */
export function readOldUnit(unitDir: string): string | null {
  const file = path.join(unitDir, OLD_UNIT);
  return lstatOrNull(file)?.isFile() ? readTextOrNull(file) : null;
}

/** The old Kinbot read its settings as THREEBOT_*; the new one reads KINBOT_*. A THREEBOT_X assignment becomes KINBOT_X unless that is set. */
const ownSetting = (key: string) => (key.startsWith("THREEBOT_") ? `KINBOT_${key.slice("THREEBOT_".length)}` : key);

/** What the old unit set itself: Kinbot writes these into every unit, so they are not carried over as the owner's. */
const OWN_ENV = new Set(["PATH", "KINBOT_HOME", "KINBOT_SERVICE", "THREEBOT_HOME", "THREEBOT_SERVICE"]);

/** The home folder of `oldHome` as written and as the system names it (`/home/x` may be a link to `/var/home/x`): the forms a unit may use. */
const homesOf = (oldHome: string) => [...new Set([path.dirname(oldHome), realpathOrSelf(path.dirname(oldHome))])];

/** The new unit: generated the way `kinbot service install` writes one, on Bun, with the owner's own `Environment=` lines carried over. */
export function newUnitText({
  oldText,
  oldHome,
  newHome,
  bun,
  cli,
}: {
  oldText: string;
  oldHome: string;
  newHome: string;
  bun: string;
  cli: string;
}): string {
  const all = [...oldText.matchAll(/^Environment=(.*)$/gm)].flatMap((m) => parseEnvironmentLine(m[1]));
  const pathEnv = all.findLast(([key]) => key === "PATH")?.[1];
  const pairs = ownerEnvironment(oldText, OWN_ENV);
  const explicit = new Set(pairs.filter(([key]) => !key.startsWith("THREEBOT_")).map(([key]) => key));
  const extraEnv: [string, string][] = [];
  for (const [key, value] of pairs) {
    const next = ownSetting(key);
    if (next !== key && explicit.has(next)) continue; // a KINBOT_X the owner set themselves wins over a THREEBOT_X
    const moved = pointAtNewFolder(value, homesOf(oldHome)).next; // every form of the folder, a home that is a link included
    extraEnv.push([next, replacePathInText(moved, oldHome, newHome) ?? moved]);
  }
  const unit = systemdUnit(
    serviceSpec({
      cli,
      home: newHome,
      runtime: "bun",
      bin: bun,
      ...(pathEnv ? { pathEnv } : {}),
      platform: "linux",
      extraEnv,
    }),
  );
  // The owner's own `EnvironmentFile=` lines (a file of settings) come along, pointing at the new folder.
  const files = oldText
    .split("\n")
    .filter((line) => line.startsWith("EnvironmentFile="))
    .map((line) => {
      const moved = pointAtNewFolder(line, homesOf(oldHome)).next;
      return replacePathInText(moved, oldHome, newHome) ?? moved;
    });
  return files.length ? unit.replace(/^Restart=/m, `${files.join("\n")}\nRestart=`) : unit;
}

/** The drop-ins folder of a unit: `<unit>.d`. */
export const dropInDir = (unitDir: string, unit: string) => path.join(unitDir, `${unit}.d`);

/** What an earlier merge left in a drop-in folder that doesn't belong to the owner (the pin of a rollback to 0.2.0). */
const NOT_OWNERS = new Set(["zz-kinbot-home.conf"]);

/** The owner's drop-ins of `threebot.service`, copied to `kinbot.service.d` with the old path replaced. Returns the files written. */
export function copyDropIns(unitDir: string, oldHome: string, newHome: string): string[] {
  const from = dropInDir(unitDir, OLD_UNIT);
  if (!lstatOrNull(from)?.isDirectory()) return [];
  const to = dropInDir(unitDir, NEW_UNIT);
  const written: string[] = [];
  for (const name of readdirSync(from)) {
    const source = path.join(from, name);
    if (NOT_OWNERS.has(name) || !lstatOrNull(source)?.isFile()) continue;
    const text = readFileSync(source, "utf8");
    mkdirSync(to, { recursive: true });
    const target = path.join(to, name);
    // Each form of the old folder (`%h/…`, `~/…`, `$HOME/…`, the absolute path), after systemd's prefixes too.
    const moved = pointAtNewFolder(text, homesOf(oldHome)).next;
    writeFileSync(target, replacePathInText(moved, oldHome, newHome) ?? moved);
    written.push(target);
  }
  return written;
}

/** Everything of the old unit that goes to a backup folder: the file and its drop-ins, as they are. */
export function saveOldUnit(unitDir: string, backupDir: string): string[] {
  const saved: string[] = [];
  const file = path.join(unitDir, OLD_UNIT);
  if (lstatOrNull(file)) {
    mkdirSync(backupDir, { recursive: true });
    copyFile(file, path.join(backupDir, OLD_UNIT));
    saved.push(path.join(backupDir, OLD_UNIT));
  }
  const dir = dropInDir(unitDir, OLD_UNIT);
  if (lstatOrNull(dir)?.isDirectory()) {
    cpSync(dir, path.join(backupDir, `${OLD_UNIT}.d`), { recursive: true, verbatimSymlinks: true });
    saved.push(path.join(backupDir, `${OLD_UNIT}.d`));
  }
  return saved;
}

/** The old unit and its drop-ins put back from a folder `saveOldUnit` wrote. */
export function restoreOldUnit(unitDir: string, backupDir: string): void {
  mkdirSync(unitDir, { recursive: true });
  const file = path.join(backupDir, OLD_UNIT);
  if (existsSync(file)) copyFile(file, path.join(unitDir, OLD_UNIT));
  const dir = path.join(backupDir, `${OLD_UNIT}.d`);
  if (existsSync(dir)) cpSync(dir, dropInDir(unitDir, OLD_UNIT), { recursive: true, verbatimSymlinks: true });
}

/** The old unit, its drop-ins and any alias link taken away. */
export function removeOldUnit(unitDir: string): void {
  rmSync(path.join(unitDir, OLD_UNIT), { force: true });
  rmSync(dropInDir(unitDir, OLD_UNIT), { recursive: true, force: true });
}

// ---------- the owner's other units ----------

/** The directives that make a unit depend on, or follow, another one. */
const DEPENDENCY =
  /^(After|Before|Requires|Requisite|Wants|BindsTo|PartOf|Upholds|Conflicts|Unit|OnFailure|OnSuccess)=(.*)$/;
const UNIT_FILE = /\.(service|timer|target|socket|path|mount|slice)$/;

/** The two folders systemd reads a user's own units from: `~/.config/systemd/user` and `~/.local/share/systemd/user`. */
export type UnitDirs = { config: string; data: string };

/** `userUnitDir`'s folder and the data one, `$XDG_DATA_HOME` only where it is inside the home (the same rule). */
export function userUnitDirs(osHome: string = homedir(), env: NodeJS.ProcessEnv = process.env): UnitDirs {
  const xdg = env.XDG_DATA_HOME;
  const data = xdg && path.isAbsolute(xdg) && isInside(osHome, xdg) ? xdg : path.join(osHome, ".local", "share");
  return { config: userUnitDir(osHome, env), data: path.join(data, "systemd", "user") };
}

/** A unit file (or a drop-in) the import edits: what it says now, and what it says after. */
export type Dependent = {
  /** The unit the file belongs to (`app.service`), also for a file in `app.service.d`. */
  unit: string;
  file: string;
  /** Where the file really is, when it is a link to a file inside the home: that is what is read, saved and written (the link stays a link). */
  target?: string;
  /**
   * Set when that file is inside the folder being renamed: what the link said (as written), so it can be put back. The link is made to
   * name the file's new place when the folder moves, and the new text is written there.
   */
  linkTo?: string;
  /** The lines that change, as they are. */
  lines: string[];
  text: string;
  next: string;
};

/** What the marker keeps of one: where it is, never its text (that is read from the backup and worked out again). */
export type DependentRef = Pick<Dependent, "unit" | "file" | "lines" | "target" | "linkTo">;

/** `threebot.service` replaced by `kinbot.service` in the dependency directives of `text`; the rest is not touched. */
export function pointAtNewUnit(text: string): { next: string; lines: string[] } {
  const lines: string[] = [];
  const next = text
    .split("\n")
    .map((line) => {
      const m = DEPENDENCY.exec(line);
      if (!m) return line;
      const words = m[2].split(/(\s+)/);
      if (!words.includes(OLD_UNIT)) return line;
      lines.push(line);
      return `${m[1]}=${words.map((word) => (word === OLD_UNIT ? NEW_UNIT : word)).join("")}`;
    })
    .join("\n");
  return { next, lines };
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The old data folder named in a unit: `%h/.threebot`, `~/.threebot`, `$HOME/.threebot`, `${HOME}/.threebot`, or the absolute path
 * of this user's home. systemd silently skips a unit whose `ConditionPathExists=` or `WorkingDirectory=` names a folder that has
 * moved, so each one is pointed at `.kinbot`. The name ends where a path or a name can't go on (`.threebot-bak`, `.threebot.db` are
 * other names), and the root starts where one can't have begun before it (`/srv/home/u/.threebot` is not this user's).
 */
export function pointAtNewFolder(text: string, homes: string[]): { next: string; lines: string[] } {
  const roots = ["%h", "~", "\\$HOME", "\\$\\{HOME\\}", ...homes.map(escapeRegExp)];
  const pattern = new RegExp(`${BEFORE_OLD_PATH}(${roots.join("|")})/\\.threebot(?![\\w.-])`, "g");
  const lines: string[] = [];
  const next = text
    .split("\n")
    .map((line) => {
      if (!pattern.test(line)) return line;
      pattern.lastIndex = 0;
      lines.push(line);
      return line.replace(pattern, "$1/.kinbot");
    })
    .join("\n");
  return { next, lines };
}

/** Both changes to one unit file, and the lines that changed (as they were). */
export function editUnitText(text: string, homes: string[]): { next: string; lines: string[] } {
  const next = pointAtNewFolder(pointAtNewUnit(text).next, homes).next;
  const after = next.split("\n");
  return { next, lines: text.split("\n").filter((line, index) => line !== after[index]) };
}

type Candidate = { unit: string; file: string };

/** The unit files and drop-ins of a folder, except the old unit's and the new one's own. */
function unitFilesOf(dir: string): Candidate[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: Candidate[] = [];
  for (const name of names) {
    if (name === OLD_UNIT || name === NEW_UNIT || name === `${OLD_UNIT}.d` || name === `${NEW_UNIT}.d`) continue;
    const full = path.join(dir, name);
    if (UNIT_FILE.test(name)) out.push({ unit: name, file: full });
    else if (name.endsWith(".d") && UNIT_FILE.test(name.slice(0, -2)) && lstatOrNull(full)?.isDirectory())
      for (const dropIn of readdirSync(full))
        if (dropIn.endsWith(".conf")) out.push({ unit: name.slice(0, -2), file: path.join(full, dropIn) });
  }
  return out;
}

/** The regular file behind `file`: itself, or what a link ends at. Null for anything else (a broken link, a folder). */
function regularTarget(file: string): { target: string; linked: boolean } | null {
  const stats = lstatOrNull(file);
  if (stats?.isFile()) return { target: file, linked: false };
  if (!stats?.isSymbolicLink()) return null;
  try {
    const target = realpathSync(file);
    return lstatOrNull(target)?.isFile() ? { target, linked: true } : null;
  } catch {
    return null;
  }
}

/**
 * Every user unit (and drop-in) in `~/.config/systemd/user` and `~/.local/share/systemd/user` that names `threebot.service` in a
 * dependency directive or the old data folder in any line. A unit that is a link to a file inside the home is edited where it really is
 * (the link stays a link); one that links outside the home is `linkedElsewhere`. The old unit and `kinbot.service` are not among them:
 * `newUnitText` makes the new one.
 */
export function findDependents(dirs: UnitDirs, homes: string[], moving: string[] = []): Dependent[] {
  const found: Dependent[] = [];
  const inside = homes.map((home) => realpathOrSelf(home));
  for (const { unit, file } of [...unitFilesOf(dirs.config), ...unitFilesOf(dirs.data)]) {
    const found1 = regularTarget(file);
    if (!found1) continue;
    if (found1.linked && !inside.some((home) => isInside(home, found1.target))) continue; // `linkedElsewhere` says so
    const text = readTextOrNull(found1.target);
    if (text === null) continue;
    const { next, lines } = editUnitText(text, homes);
    // A link into the folder that is about to be renamed: its target moves with it, so the link has to follow, even when the text
    // has nothing to change.
    const relink = found1.linked && moving.some((folder) => isInside(folder, found1.target));
    if (next === text && !relink) continue;
    found.push({
      unit,
      file,
      ...(found1.linked ? { target: found1.target } : {}),
      ...(relink ? { linkTo: readlinkSync(file) } : {}),
      lines,
      text,
      next,
    });
  }
  return found;
}

const realpathOrSelf = (file: string) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

/** The units that would change but are links to files outside the home: not edited here, listed for the owner. */
export function linkedElsewhere(dirs: UnitDirs, homes: string[]): { file: string; target: string; lines: string[] }[] {
  const out: { file: string; target: string; lines: string[] }[] = [];
  const inside = homes.map((home) => realpathOrSelf(home));
  for (const { file } of [...unitFilesOf(dirs.config), ...unitFilesOf(dirs.data)]) {
    const found = regularTarget(file);
    if (!found?.linked || inside.some((home) => isInside(home, found.target))) continue;
    const text = readTextOrNull(found.target);
    const { next, lines } = text === null ? { next: "", lines: [] } : editUnitText(text, homes);
    if (text !== null && next !== text) out.push({ file, target: found.target, lines });
  }
  return out;
}

/** Where `file`'s copy is in the backup's `dependents` folder: `<rel>` for the config folder, `.share/<rel>` for the data one. */
export function backupCopyOf(dirs: UnitDirs, dependentsDir: string, file: string): string | null {
  for (const [dir, prefix] of [
    [dirs.config, ""],
    [dirs.data, ".share"],
  ] as const) {
    const rel = path.relative(path.resolve(dir), path.resolve(file));
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return path.join(dependentsDir, prefix, rel);
  }
  return null;
}

/** Each unit file saved under the backup (as it is, a link's content for a link), so it can be put back. */
export function saveDependents(dirs: UnitDirs, dependentsDir: string, dependents: DependentRef[]): void {
  for (const { file } of dependents) {
    const copy = backupCopyOf(dirs, dependentsDir, file);
    if (!copy) continue;
    mkdirSync(path.dirname(copy), { recursive: true });
    copyFile(file, copy);
  }
}

/**
 * The edits again, from what the marker names and the copies in the backup: what is written is worked out here, never taken from
 * the marker (a file bots may reach). A file whose copy isn't in the backup, or isn't in a unit folder, is left out.
 */
export function dependentsFromBackup(
  dirs: UnitDirs,
  dependentsDir: string,
  refs: DependentRef[],
  homes: string[],
): Dependent[] {
  const out: Dependent[] = [];
  for (const ref of refs) {
    const copy = backupCopyOf(dirs, dependentsDir, ref.file);
    const text = copy ? readTextOrNull(copy) : null;
    if (text === null) continue;
    // A link into the renamed folder is where the record says (the link itself may have been made to name the new place already).
    const linked = ref.linkTo ? null : regularTarget(ref.file);
    const { next, lines } = editUnitText(text, homes);
    out.push({
      unit: ref.unit,
      file: path.resolve(ref.file),
      ...(ref.linkTo && ref.target
        ? { target: ref.target, linkTo: ref.linkTo }
        : linked?.linked
          ? { target: linked.target }
          : {}),
      lines,
      text,
      next,
    });
  }
  return out;
}

/** Replaces `file` (a link) by a link to `to`. */
function pointLink(file: string, to: string) {
  rmSync(file, { force: true });
  symlinkSync(to, file);
}

/**
 * Writes the edited units (`direction` "forward"), or the saved originals back ("back"). A link's target is written; the link stays.
 * One into the renamed folder (`linkTo`) follows the folder: `relocate` says where a path of the old folder is now; forward the link is
 * pointed at the file's new place (in the form it had: absolute, or relative to the link) and the new text written there, back the
 * original text is written where the file is now and the link says again what it said.
 */
export function writeDependents(
  dependents: Dependent[],
  direction: "forward" | "back",
  relocate: (file: string) => string = (file) => file,
): void {
  for (const { file, target, linkTo, text, next } of dependents) {
    if (linkTo && target) {
      // Where the file is: the new place if the folder has moved, the old one if it is back (or never moved).
      const moved = relocate(target);
      const where = lstatOrNull(moved) ? moved : target;
      const mode = (lstatOrNull(where)?.mode ?? 0o644) & 0o777;
      replaceFileSync(where, direction === "forward" ? next : text, mode);
      pointLink(
        file,
        direction === "back"
          ? linkTo
          : path.isAbsolute(linkTo)
            ? where
            : path.relative(realpathOrSelf(path.dirname(file)), where), // relative to where the link really is: its folder may be a link (stow)
      );
      continue;
    }
    const where = target ?? file;
    const mode = lstatOrNull(where)?.mode ?? 0o644;
    replaceFileSync(where, direction === "forward" ? next : text, mode & 0o777);
  }
}

/**
 * The timers that start `services` (or are themselves among the units the import edits): the `.timer` of the same name, or one whose
 * `Unit=` names the service. A timer can fire in the middle of the import, and a oneshot that makes a folder under the old name would
 * bring it back after the rename. Only timers in `unitDir` are looked at.
 */
export function timersFor(dirs: UnitDirs, services: string[], alsoTimers: string[] = []): string[] {
  const found = new Set(alsoTimers.filter((name) => name.endsWith(".timer")));
  for (const dir of [dirs.config, dirs.data]) {
    let names: string[];
    try {
      names = readdirSync(dir).filter((name) => name.endsWith(".timer"));
    } catch {
      continue;
    }
    for (const name of names) {
      const text = readTextOrNull(path.join(dir, name)) ?? "";
      const target = /^Unit=(\S+)\s*$/m.exec(text)?.[1] ?? `${name.slice(0, -".timer".length)}.service`;
      if (services.includes(target)) found.add(name);
    }
  }
  return [...found].toSorted();
}
