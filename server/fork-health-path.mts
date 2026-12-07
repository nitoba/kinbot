// fork: why a provider's command is "not found" by a service that finds it fine in a terminal (issue #69). A background
// service starts with the PATH it was installed with and never reads the shell's startup files, so a program that a
// version manager put in a folder of its own (fnm, nvm, Volta, Bun, mise) is invisible to it. This looks where those
// managers keep programs, says which folder holds the command, and rewrites the service's own PATH line to include it.
import { accessSync, constants, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { isVanishingDir } from "./fork-runtime.mts";
import { usualDirs } from "./fork-providers-cli.mts";

const runnable = (file: string, platform: NodeJS.Platform) => {
  try {
    if (!statSync(file).isFile()) return false;
    if (platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

const names = (name: string, platform: NodeJS.Platform) =>
  platform === "win32" ? [name, `${name}.exe`, `${name}.cmd`] : [name];

/** The first folder of `dirs` that holds `name`, as `{ dir, file }`; null when none does. */
export function locate(
  name: string,
  dirs: readonly string[],
  platform: NodeJS.Platform = process.platform,
): { dir: string; file: string } | null {
  for (const dir of dirs) {
    if (!dir || !path.isAbsolute(dir)) continue;
    for (const candidate of names(name, platform)) {
      const file = path.join(dir, candidate);
      if (runnable(file, platform)) return { dir, file };
    }
  }
  return null;
}

/** The newest few folders of `<root>/<version>/<rest>`: `fnm/node-versions/v22.1.0/installation/bin`. */
function versioned(root: string, ...rest: string[]): string[] {
  try {
    return readdirSync(root)
      .toSorted((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .slice(0, 8)
      .map((version) => path.join(root, version, ...rest));
  } catch {
    return [];
  }
}

/**
 * Where a person's tools usually live when they are not on a service's PATH, nearest to the common first. Folders that
 * only exist for one terminal (fnm's `fnm_multishells`) are never listed: they are gone after a reboot.
 */
export function candidateDirs(
  home: string,
  { platform = process.platform, env = process.env }: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {},
): string[] {
  const fnmRoots = [
    env.FNM_DIR,
    path.join(home, ".local", "share", "fnm"),
    path.join(home, ".fnm"),
    path.join(home, "Library", "Application Support", "fnm"),
  ].filter((dir): dir is string => Boolean(dir));
  const nvmRoots = [env.NVM_DIR, path.join(home, ".nvm")].filter((dir): dir is string => Boolean(dir));
  const bun = env.BUN_INSTALL ? [path.join(env.BUN_INSTALL, "bin")] : [];
  const all = [
    ...usualDirs(home, platform),
    ...bun,
    ...fnmRoots.flatMap((root) => versioned(path.join(root, "node-versions"), "installation", "bin")),
    ...nvmRoots.flatMap((root) => versioned(path.join(root, "versions", "node"), "bin")),
    path.join(home, ".volta", "bin"),
    path.join(home, ".local", "share", "mise", "shims"),
    path.join(home, ".asdf", "shims"),
    path.join(home, ".npm-global", "bin"),
    path.join(home, ".cargo", "bin"),
    path.join(home, ".local", "share", "pnpm"),
    ...(platform === "linux" ? ["/home/linuxbrew/.linuxbrew/bin"] : []),
  ];
  return [...new Set(all)].filter((dir) => !isVanishingDir(dir));
}

/** What a command's lookup says: found by the service's own PATH, found only elsewhere, or nowhere. */
export type CommandSearch =
  { kind: "on-path"; file: string } | { kind: "elsewhere"; dir: string; file: string } | { kind: "missing" };

/** Looks for `name` on `servicePath` (what the service sees), then in the folders a tool usually hides in. */
export function searchCommand(
  name: string,
  {
    servicePath,
    home,
    platform = process.platform,
    env = process.env,
  }: {
    servicePath: string;
    home: string;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
  },
): CommandSearch {
  const system = platform === "win32" ? [] : ["/usr/bin", "/bin"];
  const seen = locate(name, [...servicePath.split(path.delimiter), ...system], platform);
  if (seen) return { kind: "on-path", file: seen.file };
  const found = locate(name, candidateDirs(home, { platform, env }), platform);
  return found ? { kind: "elsewhere", ...found } : { kind: "missing" };
}

const PATH_LINE = {
  // systemd: Environment="PATH=/a:/b" (quoted when it has a space) or Environment=PATH=/a:/b
  systemd: /^(Environment=)("?)PATH=(.*?)\2$/m,
  // launchd: <key>PATH</key><string>/a:/b</string>
  launchd: /(<key>PATH<\/key>\s*<string>)([^<]*)(<\/string>)/,
  // the Windows runner: set "PATH=C:\a;C:\b"
  windows: /^(set ")PATH=(.*)(")(?=\r?$)/m,
} as const;

const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The service file with `dir` first on its PATH line, or the same text when `dir` is already there or the file has no
 * PATH line this knows how to edit (null: the caller says so rather than writing a file that changed nothing).
 */
export function withDirOnPath(
  text: string,
  dir: string,
  kind: keyof typeof PATH_LINE,
  delimiter: string = kind === "windows" ? ";" : ":",
): string | null {
  if (kind === "systemd") {
    const match = PATH_LINE.systemd.exec(text);
    if (!match) return null;
    const current = match[3].replace(/\\\\/g, "\\").replace(/\\"/g, '"');
    if (current.split(delimiter).includes(dir)) return text;
    const next = `${dir}${delimiter}${current}`;
    const quoted = /[\s"\\]/.test(`PATH=${next}`)
      ? `"PATH=${next.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`
      : `PATH=${next}`;
    return text.replace(PATH_LINE.systemd, () => `Environment=${quoted}`);
  }
  if (kind === "launchd") {
    const match = PATH_LINE.launchd.exec(text);
    if (!match) return null;
    const current = match[2]
      .replace(/&quot;/g, '"')
      .replace(/&gt;/g, ">")
      .replace(/&lt;/g, "<")
      .replace(/&amp;/g, "&");
    if (current.split(delimiter).includes(dir)) return text;
    return text.replace(
      PATH_LINE.launchd,
      (_all, open: string, _old: string, close: string) =>
        `${open}${escapeXml(`${dir}${delimiter}${current}`)}${close}`,
    );
  }
  const match = PATH_LINE.windows.exec(text);
  if (!match) return null;
  if (match[2].split(delimiter).includes(dir)) return text;
  return text.replace(
    PATH_LINE.windows,
    (_all, open: string, current: string, close: string) => `${open}PATH=${dir}${delimiter}${current}${close}`,
  );
}

/** Which kind of service file this platform writes. */
export const unitKind = (platform: NodeJS.Platform): keyof typeof PATH_LINE | null =>
  platform === "linux" ? "systemd" : platform === "darwin" ? "launchd" : platform === "win32" ? "windows" : null;
