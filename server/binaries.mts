// What the gateway (and the CLI) start by name, `git`, `tar`, `tailscale`, `cloudflared`, `t3`, is looked up on
// PATH, and PATH holds folders a bot writes from inside the isolation wrapper (`~/.bun/bin`, `~/.cargo/bin`): a `git`
// planted there would run as the user, outside the sandbox. While bots are isolated, only a copy no bot can change is
// started: one inside a folder the wrapper makes read-only, or one where the user can't write (the system's).
// docs/design/ISOLATION.md, "O que o gateway executa".
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import path from "node:path";

/** What the wrapper makes read-only inside the sandbox, as real paths. */
export type Locked = { dirs: string[]; files: string[] };
export type BinaryPolicy = { isolated: () => boolean; locked: () => Locked };

let policy: BinaryPolicy | undefined;
/** The gateway and the CLI say, once, how to tell whether bots are isolated and what the wrapper locks. */
export function guardBinaries(next: BinaryPolicy | undefined) {
  policy = next;
}

/** Whether bots are isolated right now. */
export const botsIsolated = () => policy?.isolated() === true;

const writable = (file: string) => {
  try {
    accessSync(file, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

const inside = (dir: string, file: string) =>
  file === dir || file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/**
 * Whether no process with the user's rights inside the wrapper can change `real` (a path with no link in it): it is a
 * file the wrapper locks, or in a folder it locks, or neither it nor a folder above it is the user's to write.
 */
export function lockedFromBots(real: string, locked: Locked): boolean {
  if (locked.files.includes(real) || locked.dirs.some((dir) => inside(dir, real))) return true;
  if (writable(real)) return false;
  for (let dir = path.dirname(real); ; dir = path.dirname(dir)) {
    if (writable(dir)) return false;
    if (dir === path.dirname(dir)) return true;
  }
}

const runnable = (file: string) => {
  try {
    return statSync(file).isFile() && (process.platform === "win32" || (accessSync(file, constants.X_OK), true));
  } catch {
    return false;
  }
};
/**
 * What `spawn` needs to start `command`. Windows starts a `.cmd` or `.bat` (npm's programs are) only through cmd.exe, which gets one
 * line, quoted here; anywhere else, and for a real program, the command as it is.
 */
export function startable(command: string, args: string[]) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(command))
    return { command, args, windowsVerbatimArguments: false };
  const line = [command, ...args].map((value) => `"${value.replace(/"/g, '""')}"`).join(" ");
  return {
    command: process.env.ComSpec || "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

// The bare name last on Windows: npm puts a shell script there beside the `.cmd`, and Windows can't start it.
const names = (name: string) =>
  process.platform === "win32" ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];

/**
 * Where `name` is: the first on `pathEnv`, then in `also`, then `/usr/bin` and `/bin`. While bots are isolated, only a
 * copy `lockedFromBots`, by its real path (a link on the way is not followed again when it runs). Null when none is.
 */
export function findBinary(
  name: string,
  {
    pathEnv = process.env.PATH ?? "",
    also = [],
    strict = false,
  }: {
    pathEnv?: string;
    also?: string[];
    /** Hold it to `lockedFromBots` even while bots aren't isolated: the sandbox itself (`bwrap`), written into the wrapper. */
    strict?: boolean;
  } = {},
): string | null {
  const locked = strict || policy?.isolated() ? (policy?.locked() ?? { dirs: [], files: [] }) : null;
  const system = process.platform === "win32" ? [] : ["/usr/bin", "/bin"];
  const dirs = [...pathEnv.split(path.delimiter), ...also, ...system].filter((dir) => path.isAbsolute(dir));
  for (const dir of new Set(dirs))
    for (const candidate of names(name).map((file) => path.join(dir, file))) {
      if (!runnable(candidate)) continue;
      if (!locked) return candidate;
      const real = realpathSync(candidate);
      if (lockedFromBots(real, locked)) return real;
    }
  return null;
}

/** Whether a program found some other way (`stableRuntime`) may run: always while bots aren't isolated. */
export function mayRun(file: string): boolean {
  if (!policy?.isolated()) return true;
  try {
    return lockedFromBots(realpathSync(file), policy.locked());
  } catch {
    return false;
  }
}

/** What to start for `name`: the bare name (spawn looks it up) while bots aren't isolated, else `findBinary`'s answer. */
export function binary(name: string, options?: { pathEnv?: string; also?: string[] }): string {
  if (!policy?.isolated()) return name;
  const found = findBinary(name, options);
  if (found) return found;
  throw new Error(
    `No ${name} that a bot can't change was found: while bots are isolated, Kinbot runs ${name} only from a system folder or one the bots can't write. Install it with the system's package manager.`,
  );
}

const realOrAsIs = (file: string) => {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
  }
};

/** The real path of each folder and file the wrapper locks (`isolationPlan`'s read-only lists). */
export const lockedOf = ({ readOnlyDirs, readOnlyFiles }: { readOnlyDirs: string[]; readOnlyFiles: string[] }) => ({
  dirs: readOnlyDirs.map(realOrAsIs),
  files: readOnlyFiles.map(realOrAsIs),
});
