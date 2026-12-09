// The systemd side of `kinbot import-threebot` (fork-import-threebot.mts): the old Kinbot's unit, `threebot.service`, becomes
// `kinbot.service` on Bun, with the owner's own `Environment=` lines and drop-ins; the owner's other units that name the old one
// are shown, copied and pointed at the new one. Linux only: that is where the old Kinbot ran as a service for this owner.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { parseEnvironmentLine, ownerEnvironment } from "./fork-unit-env.mts";
import { isInside, lstatOrNull, replacePathInText } from "./fork-import-home.mts";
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
    extraEnv.push([next, replacePathInText(value, oldHome, newHome) ?? value]);
  }
  return systemdUnit(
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
    writeFileSync(target, replacePathInText(text, oldHome, newHome) ?? text);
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
    cpSync(file, path.join(backupDir, OLD_UNIT));
    saved.push(path.join(backupDir, OLD_UNIT));
  }
  const dir = dropInDir(unitDir, OLD_UNIT);
  if (lstatOrNull(dir)?.isDirectory()) {
    cpSync(dir, path.join(backupDir, `${OLD_UNIT}.d`), { recursive: true });
    saved.push(path.join(backupDir, `${OLD_UNIT}.d`));
  }
  return saved;
}

/** The old unit and its drop-ins put back from a folder `saveOldUnit` wrote. */
export function restoreOldUnit(unitDir: string, backupDir: string): void {
  mkdirSync(unitDir, { recursive: true });
  const file = path.join(backupDir, OLD_UNIT);
  if (existsSync(file)) cpSync(file, path.join(unitDir, OLD_UNIT));
  const dir = path.join(backupDir, `${OLD_UNIT}.d`);
  if (existsSync(dir)) cpSync(dir, dropInDir(unitDir, OLD_UNIT), { recursive: true });
}

/** The old unit, its drop-ins and any alias link taken away. */
export function removeOldUnit(unitDir: string): void {
  rmSync(path.join(unitDir, OLD_UNIT), { force: true });
  rmSync(dropInDir(unitDir, OLD_UNIT), { recursive: true, force: true });
}

// ---------- the owner's other units ----------

/** The directives that make a unit depend on, or follow, another one. */
const DEPENDENCY = /^(After|Before|Requires|Requisite|Wants|BindsTo|PartOf|Upholds|Conflicts)=(.*)$/;
const UNIT_FILE = /\.(service|timer|target|socket|path|mount|slice)$/;

/** A unit file (or a drop-in of one) the import edits: what it says now, and what it says after. */
export type Dependent = {
  /** The unit the file belongs to (`app.service`), also for a file in `app.service.d`. */
  unit: string;
  file: string;
  /** The lines that change, as they are. */
  lines: string[];
  text: string;
  next: string;
};

/** What the marker keeps of one: where it is, never its text (that is read from the backup and worked out again). */
export type DependentRef = Pick<Dependent, "unit" | "file" | "lines">;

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
 * moved, so each one is pointed at `.kinbot`. A longer name (`.threebot-bak`, `.threebot.db`) is not this folder.
 */
export function pointAtNewFolder(text: string, homes: string[]): { next: string; lines: string[] } {
  const roots = ["%h", "~", "\\$HOME", "\\$\\{HOME\\}", ...homes.map(escapeRegExp)];
  const pattern = new RegExp(`(${roots.join("|")})/\\.threebot(?=$|[/\\s"':;,)=])`, "g");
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

/**
 * Every user unit (and drop-in) that names `threebot.service` in a dependency directive or the old data folder in any line. Its
 * own unit and `kinbot.service` are not among them: `newUnitText` makes the new one.
 */
export function findDependents(unitDir: string, homes: string[]): Dependent[] {
  const found: Dependent[] = [];
  let names: string[];
  try {
    names = readdirSync(unitDir);
  } catch {
    return found;
  }
  const check = (unit: string, file: string) => {
    if (!lstatOrNull(file)?.isFile()) return;
    const text = readTextOrNull(file);
    if (text === null) return;
    const { next, lines } = editUnitText(text, homes);
    if (next !== text) found.push({ unit, file, lines, text, next });
  };
  for (const name of names) {
    if (name === OLD_UNIT || name === NEW_UNIT || name === `${OLD_UNIT}.d` || name === `${NEW_UNIT}.d`) continue;
    const full = path.join(unitDir, name);
    if (UNIT_FILE.test(name)) check(name, full);
    else if (name.endsWith(".d") && UNIT_FILE.test(name.slice(0, -2)) && lstatOrNull(full)?.isDirectory())
      for (const dropIn of readdirSync(full))
        if (dropIn.endsWith(".conf")) check(name.slice(0, -2), path.join(full, dropIn));
  }
  return found;
}

/** Each unit file saved under `<backupDir>/<its path relative to the unit folder>`, as it is. */
export function saveDependents(unitDir: string, backupDir: string, dependents: DependentRef[]): void {
  for (const { file } of dependents) {
    const target = path.join(backupDir, path.relative(unitDir, file));
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(file, target);
  }
}

/**
 * The edits again, from what the marker names and the copies in the backup: what is written is worked out here, never taken from
 * the marker (a file bots may reach). A file whose copy isn't in the backup is left out.
 */
export function dependentsFromBackup(
  unitDir: string,
  backupDir: string,
  refs: DependentRef[],
  homes: string[],
): Dependent[] {
  const out: Dependent[] = [];
  for (const ref of refs) {
    const rel = path.relative(path.resolve(unitDir), path.resolve(ref.file));
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) continue;
    const text = readTextOrNull(path.join(backupDir, rel));
    if (text === null) continue;
    const { next, lines } = editUnitText(text, homes);
    out.push({ unit: ref.unit, file: path.join(unitDir, rel), lines, text, next });
  }
  return out;
}

/** Writes the edited units (`direction` "forward"), or the saved originals back ("back"). */
export function writeDependents(dependents: Dependent[], direction: "forward" | "back"): void {
  for (const { file, text, next } of dependents) {
    const mode = lstatOrNull(file)?.mode ?? 0o644;
    replaceFileSync(file, direction === "forward" ? next : text, mode & 0o777);
  }
}
