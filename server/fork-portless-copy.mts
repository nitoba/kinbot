// fork: the copy of the portless package the proxy's service runs (issue #88, security review of #114).
//
// The proxy's unit runs `bun <copy>/dist/cli.js` as the person, outside Kinbot's runtime folder, so an update or `kinbot uninstall`
// never leaves a shared proxy's service pointing at a file that is gone. A file a process can change is a file that process can
// run at every login, so the copy is never trusted as found: it is checked against a digest of the exact portless release this
// Kinbot is made for (PORTLESS_TREE_SHA256), before it is used, and again before every start of the unit (`kinbot address
// verify-copy`, the unit's ExecStartPre). One that differs is rebuilt from the package in the Kinbot release, and that package is
// checked against the same digest first. Nothing that runs as root ever executes a file from here (fork-portless-ca.mts).
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { assertOwnDir } from "./fork-portless-ca.mts";

/** The portless this Kinbot is made for; `server/package.json` pins the same version (a test compares them). */
export const PORTLESS_VERSION = "0.19.0";
/**
 * The digest of `node_modules/portless` for PORTLESS_VERSION (`treeDigest`): every file's path and SHA-256, sorted. Bumping the
 * version means bumping this: `bun -e 'import {treeDigest} from "./server/fork-portless-copy.mts"; console.log(treeDigest("node_modules/portless"))'`.
 */
export const PORTLESS_TREE_SHA256 = "4f555bb8692c0aa445e3bf257ed84d0d4181b9028aef7c001b0db29c78fc1b89";

/** A digest of a folder's files (path and content), or null when it holds a link, a special file or can't be read: such a folder is not the package. */
export function treeDigest(dir: string): string | null {
  const lines: string[] = [];
  const walk = (current: string): boolean => {
    let entries: string[];
    try {
      entries = readdirSync(current).toSorted();
    } catch {
      return false;
    }
    for (const name of entries) {
      const file = path.join(current, name);
      const stat = lstatSync(file);
      if (stat.isDirectory()) {
        if (!walk(file)) return false;
      } else if (stat.isFile()) {
        const relative = path.relative(dir, file).split(path.sep).join("/");
        lines.push(`${relative}\0${createHash("sha256").update(readFileSync(file)).digest("hex")}`);
      } else return false;
    }
    return true;
  };
  if (!existsSync(dir) || !walk(dir)) return null;
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/** Where the copy is: outside Kinbot's runtime folder, one folder per portless version. */
export const copyDirOf = (dataDir: string) => path.join(dataDir, "portless", PORTLESS_VERSION);

export type CopyState = "ok" | "changed" | "missing";
export function copyState(dataDir: string, digest = PORTLESS_TREE_SHA256): CopyState {
  const dir = copyDirOf(dataDir);
  if (!existsSync(dir)) return "missing";
  return treeDigest(dir) === digest ? "ok" : "changed";
}

/**
 * The entry script of a verified copy: used as it is when its digest is the pinned one, otherwise rebuilt from `bundled`, which
 * must match the digest too (a release that doesn't carry the portless it was made for is refused, never copied).
 */
export function stableEntry({
  bundled,
  dataDir,
  digest = PORTLESS_TREE_SHA256,
}: {
  bundled: string;
  dataDir: string;
  digest?: string;
}): string {
  const target = copyDirOf(dataDir);
  const entry = path.join(target, "dist", "cli.js");
  // A link or a folder of someone else's on the way is not the place Kinbot keeps the program the proxy runs.
  assertOwnDir(dataDir);
  assertOwnDir(path.dirname(target));
  if (copyState(dataDir, digest) === "ok") return entry;
  if (treeDigest(bundled) !== digest)
    throw new Error(`the portless in ${bundled} is not the release Kinbot was made for, so it was not used`);
  const staging = `${target}.staging-${process.pid}`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  cpSync(bundled, staging, { recursive: true, dereference: false });
  if (treeDigest(staging) !== digest) {
    rmSync(staging, { recursive: true, force: true });
    throw new Error("the copy of portless didn't match what was copied");
  }
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  return entry;
}

// ---------- the Bun that runs it ----------

/**
 * The proxy's service must not run a `bun` a bot could have changed (`~/.bun/bin/bun` is on a bot's reach unless isolation locks it,
 * and isolation can be switched on after the setup). So it runs a COPY of the Bun that ran Kinbot's setup, kept beside the copy of
 * portless in a folder bots only read, with its SHA-256 in `bun.sha256` in `sha256sum --check` form. The unit's first
 * `ExecStartPre` is `sha256sum --check` on that file: the system's own program, not a Bun, decides whether the copy may run. The
 * manifest sits next to the copy, so it protects exactly as much as that folder does: it catches a changed or half-written copy, and
 * against a bot it relies on the folder being read-only for bots (made before any bot session, locked by the isolation plan). It is no
 * defence against something that can write both. `kinbot doctor` checks the same.
 */
export const bunCopyPath = (dataDir: string) => path.join(dataDir, "bun", "bun");
export const bunManifestPath = (dataDir: string) => path.join(dataDir, "bun.sha256");

const sha256File = (file: string): string | null => {
  try {
    return createHash("sha256").update(readFileSync(file)).digest("hex");
  } catch {
    return null;
  }
};

/** Copies `source` (the Bun running this CLI) into `dataDir` and writes the manifest. The copy is left alone when it already is the same bytes. */
export function copyBun({ source, dataDir }: { source: string; dataDir: string }): {
  path: string;
  manifest: string;
  sha256: string;
} {
  assertOwnDir(dataDir);
  const target = bunCopyPath(dataDir);
  const manifest = bunManifestPath(dataDir);
  const wanted = sha256File(source);
  if (!wanted) throw new Error(`${source} can't be read`);
  if (sha256File(target) !== wanted) {
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    assertOwnDir(path.dirname(target));
    const staging = `${target}.staging-${process.pid}`;
    rmSync(staging, { force: true });
    copyFileSync(source, staging);
    chmodSync(staging, 0o755);
    if (sha256File(staging) !== wanted) {
      rmSync(staging, { force: true });
      throw new Error("the copy of Bun didn't match what was copied");
    }
    renameSync(staging, target);
  }
  writeFileSync(manifest, `${wanted}  ${target}\n`, { mode: 0o644 });
  return { path: target, manifest, sha256: wanted };
}

/** Whether the copy of Bun is still the bytes the manifest names. */
export function bunCopyState(dataDir: string): CopyState {
  const target = bunCopyPath(dataDir);
  if (!existsSync(target) || !existsSync(bunManifestPath(dataDir))) return "missing";
  let line: string;
  try {
    line = readFileSync(bunManifestPath(dataDir), "utf8").trim();
  } catch {
    return "missing";
  }
  const [sum, ...rest] = line.split(/\s+/);
  return rest.join(" ") === target && sum === sha256File(target) ? "ok" : "changed";
}
