// (#280) A bot can write its whole folder, and the home folder holds what the owner's own programs read and run, so neither it nor a
// folder that holds it becomes a bot's. `holdsHome` judges a folder on this machine by what it is on disk, `looksLikeHome` one on another.
import { promises as fs } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";

const real = (file: string) => fs.realpath(file).catch(() => path.resolve(file));

/** The folder's identity on disk, the same through a link, another mount or another spelling; null when it can't be read. */
async function identity(file: string): Promise<string | null> {
  // `lstat` of the resolved path: Node 22 under `--permission` ends the process when a promised `stat` is denied.
  const stat = await fs.lstat(await real(file), { bigint: true }).catch(() => null);
  return stat && stat.ino !== 0n ? `${stat.dev}:${stat.ino}` : null;
}

function upwards(file: string): string[] {
  const parent = path.dirname(file);
  return parent === file ? [file] : [file, ...upwards(parent)];
}

/** `HOME` as this process has it, and the account's own, which a service started with another `HOME` still has. */
function homes(): string[] {
  const own = [homedir()];
  try {
    own.push(userInfo().homedir);
  } catch {} // an account with no entry
  return own.filter((home) => path.isAbsolute(home));
}

const holds = (outer: string, inner: string) => outer === "/" || `${inner}/`.startsWith(`${outer}/`);

/** Where else Linux mounts what is at `file` (a bind mount, or its disk mounted twice), from `/proc/self/mountinfo`'s text. */
export function otherMounts(file: string, mountinfo: string): string[] {
  const mounts = mountinfo.split("\n").flatMap((line) => {
    const [, , device, root, at] = line
      .split(" ")
      .map((field) => field.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))));
    return device && root && at ? [{ device, root, at }] : [];
  });
  // The nearest one, and the last mounted there, is the one that shows.
  const own = mounts
    .filter(({ at }) => holds(at, file))
    .reduce<(typeof mounts)[number] | null>(
      (best, mount) => (best && best.at.length > mount.at.length ? best : mount),
      null,
    );
  if (!own) return [];
  const onDisk = path.posix.join(own.root, path.posix.relative(own.at, file));
  return mounts
    .filter((mount) => mount !== own && mount.device === own.device && holds(mount.root, onDisk))
    .map((mount) => path.posix.join(mount.at, path.posix.relative(mount.root, onDisk)));
}

/** Every path that leads to `home`: as written, resolved, and where else its disk is mounted. */
async function namesOf(home: string): Promise<string[]> {
  const at = await real(home);
  const others =
    process.platform === "darwin"
      ? [`/System/Volumes/Data${at}`]
      : otherMounts(at, await fs.readFile("/proc/self/mountinfo", "utf8").catch(() => ""));
  const id = await identity(at);
  const same = await Promise.all(others.map(async (other) => id !== null && (await identity(other)) === id));
  return [path.resolve(home), at, ...others.filter((_, index) => same[index])];
}

/** Whether `dir` is the home folder or holds it, whatever path leads there. */
export async function holdsHome(dir: string, own: string[] = homes()): Promise<boolean> {
  const above = new Set((await Promise.all(own.map(namesOf))).flat().flatMap(upwards));
  if (above.has(path.resolve(dir)) || above.has(await real(dir))) return true;
  const id = await identity(dir);
  return id !== null && (await Promise.all([...above].map(identity))).includes(id);
}

/** The same for a folder on another machine, by its path alone: where Linux, macOS and Windows keep home folders. */
export function looksLikeHome(dir: string): boolean {
  if (/^[a-z]:|^\\\\/i.test(dir)) {
    const inDrive = path.win32
      .normalize(dir)
      .toLowerCase()
      .replace(/^\\\\[?.]\\(?:unc\\)?/, "")
      .replace(/^(?:\\\\)?[^\\]+\\([a-z])\$(?=\\|$)/, "$1:")
      .replace(/\\+$/, "");
    return /^[a-z]:(?:\\(?:users|documents and settings)(?:\\[^\\]+)?)?$/.test(inDrive);
  }
  const plain = path.posix
    .normalize(dir)
    .toLowerCase()
    .replace(/\/+$/, "")
    .replace(/^\/system\/volumes\/data(?=\/|$)/, "")
    .replace(/^\/private(?=\/|$)/, "");
  // `/mnt/c` is a Windows disk seen from WSL; `/volume1/homes` and `/var/services/homes` are a Synology's.
  return /^(?:\/(?:var\/|export\/|mnt\/[a-z]\/)?(?:home|users)(?:\/[^/]+)?|\/(?:volume\d+|var\/services)(?:\/homes(?:\/[^/]+)?)?|\/(?:var\/)?root|\/var|\/export|\/mnt(?:\/[a-z])?|\/system(?:\/volumes)?)?$/.test(
    plain,
  );
}
