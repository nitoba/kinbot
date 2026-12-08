// fork: the ai-memory release Kinbot runs for its bots' memory (issue #112), pinned to one version with the SHA-256 of each
// archive. Kinbot installs it itself, under THREEBOT_HOME/runtime/ai-memory/<version>/: `runtime/` is the folder an isolated bot
// can't write (isolationPlan().readOnlyDirs), so the gateway never starts a binary a bot could have swapped. Without the
// binary nothing else breaks: the bots keep their Markdown memory and Health says so.
//
// Bumping the pin is a deliberate act: change the version and the four digests together (`gh release view v<version> --json
// assets` lists them; the `.sha256` files beside each archive say the same), then re-run the isolation probes of
// server/fork-memory-store.test.mts against the new binary (docs/design/MEMORY.md, "Upgrading ai-memory").
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import https from "node:https";
import path from "node:path";
import { binary } from "./fork-binaries.mts";

export const AI_MEMORY_VERSION = "3.7.4";
export const AI_MEMORY_REPO = "akitaonrails/ai-memory";

export type AiMemoryAsset = { name: string; sha256: string };
export type AiMemoryPlatform = "linux-x64" | "linux-arm64" | "darwin-x64" | "darwin-arm64";

/** The archives of the pinned release, by `<platform>-<arch>`. Windows has none: bots there keep the Markdown files. */
export const AI_MEMORY_ASSETS: Record<AiMemoryPlatform, AiMemoryAsset> = {
  "linux-x64": {
    name: "ai-memory-linux-x86_64.tar.gz",
    sha256: "45e29934f9c25f8a09f5a62d0a90e33a54bb60f2f800e5ea44e4778f560e27dd",
  },
  "linux-arm64": {
    name: "ai-memory-linux-aarch64.tar.gz",
    sha256: "703c03a03e3f347b0cc35b4f7b90d990f79bfff95c0fa24b3a52ca5919fe83cf",
  },
  "darwin-x64": {
    name: "ai-memory-macos-x86_64.tar.gz",
    sha256: "6d4c9efa8cddd3b09fbe54b01015acd3b61736cd49e4e81c63d3ece5e17a6860",
  },
  "darwin-arm64": {
    name: "ai-memory-macos-aarch64.tar.gz",
    sha256: "7fef6c992c8682d5cfee00a5a70649c2c797768dfbe9a15a46bbe2b41acc83f2",
  },
};

/** The longest archive taken: the real ones are about 25 MB, so a download that keeps going is stopped. */
const MAX_ARCHIVE_BYTES = 80 * 1024 * 1024;

export function platformOf(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): AiMemoryPlatform | null {
  const key = `${platform === "darwin" ? "darwin" : platform === "linux" ? "linux" : ""}-${arch}`;
  return key in AI_MEMORY_ASSETS ? (key as AiMemoryPlatform) : null;
}

export const releaseUrl = (asset: AiMemoryAsset, version = AI_MEMORY_VERSION) =>
  `https://github.com/${AI_MEMORY_REPO}/releases/download/v${version}/${asset.name}`;

/** `THREEBOT_HOME/runtime/ai-memory`: one folder per version, so an upgrade never overwrites the binary that runs. */
export const releaseRoot = (home: string) => path.join(home, "runtime", "ai-memory");
export const releaseDir = (home: string, version = AI_MEMORY_VERSION) => path.join(releaseRoot(home), version);
export const releaseBinary = (home: string, version = AI_MEMORY_VERSION) =>
  path.join(releaseDir(home, version), "ai-memory");

/** The pinned binary when it is there and runs, else null. */
export async function installedBinary(home: string, version = AI_MEMORY_VERSION): Promise<string | null> {
  const file = releaseBinary(home, version);
  try {
    const stat = await fs.lstat(file);
    return stat.isFile() && !stat.isSymbolicLink() ? file : null;
  } catch {
    return null;
  }
}

/** Fetches `url` into `file`, following GitHub's redirects, never past `limit` bytes. Rejects on any status but 200. */
export function download(
  url: string,
  file: string,
  { limit = MAX_ARCHIVE_BYTES, timeoutMs = 120_000, hops = 5 } = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    if (target.protocol !== "https:")
      return reject(new Error(`Only https downloads are taken, not ${target.protocol}`));
    const request = https.get(
      target,
      { headers: { "user-agent": "kinbot", accept: "application/octet-stream" } },
      (response) => {
        const status = response.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.resume();
          if (hops <= 0) return reject(new Error("Too many redirects"));
          return download(new URL(response.headers.location, target).toString(), file, {
            limit,
            timeoutMs,
            hops: hops - 1,
          }).then(resolve, reject);
        }
        if (status !== 200) {
          response.resume();
          return reject(new Error(`The download answered ${status}`));
        }
        const out = createWriteStream(file, { mode: 0o600 });
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > limit) {
            request.destroy(new Error("The download is larger than expected"));
            out.destroy();
          }
        });
        response.pipe(out);
        out.on("finish", () => resolve(size));
        out.on("error", reject);
        response.on("error", reject);
      },
    );
    request.setTimeout(timeoutMs, () => request.destroy(new Error("The download timed out")));
    request.on("error", reject);
  });
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  const handle = await fs.open(file, "r");
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk as Buffer);
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

function run(command: string, args: string[], timeoutMs = 20_000): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: "/usr/bin:/bin", LANG: "C" },
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => (clearTimeout(timer), reject(error)));
    child.on("close", (code) => (clearTimeout(timer), resolve({ code, out })));
  });
}

export type InstallDeps = {
  /** Fetches the archive into the file; returns its size. */
  download?: (url: string, file: string) => Promise<number>;
  /** Unpacks the one member `./ai-memory` of the archive into the folder. */
  extract?: (archive: string, into: string) => Promise<void>;
  /** The archives and their digests, for a test that builds its own. */
  assets?: Record<string, AiMemoryAsset>;
  version?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Proves the unpacked binary is the pinned release: runs `--version`. */
  verify?: (file: string, version: string) => Promise<void>;
  log?: (line: string) => void;
};

async function extractMember(archive: string, into: string) {
  // Only the one member is taken, by name: nothing else in the archive can land anywhere.
  const { code, out } = await run(binary("tar"), [
    "-xzf",
    archive,
    "-C",
    into,
    "--no-same-owner",
    "--no-same-permissions",
    "./ai-memory",
  ]);
  if (code !== 0) throw new Error(`Unpacking the archive failed: ${out.trim().split("\n").at(-1) ?? code}`);
}

async function verifyVersion(file: string, version: string) {
  const { code, out } = await run(file, ["--version"], 10_000);
  if (code !== 0 || !out.includes(version))
    throw new Error(`The unpacked program doesn't say it is ai-memory ${version}`);
}

export type InstallResult = { installed: boolean; binary: string; version: string };

/**
 * Downloads the pinned release, checks its SHA-256 before anything is unpacked, unpacks the one program, runs it once to
 * check its version and moves it into `runtime/ai-memory/<version>/` in one rename. Nothing is left half there: the folder
 * is either complete or absent. An install that is already there is left alone.
 */
export async function installAiMemory(home: string, deps: InstallDeps = {}): Promise<InstallResult> {
  const version = deps.version ?? AI_MEMORY_VERSION;
  const key = platformOf(deps.platform, deps.arch);
  const asset = key ? (deps.assets ?? AI_MEMORY_ASSETS)[key] : null;
  if (!key || !asset) throw new Error("Memory search isn't available for this system yet.");
  const existing = await installedBinary(home, version);
  if (existing) return { installed: false, binary: existing, version };

  const root = releaseRoot(home);
  await fs.mkdir(root, { recursive: true, mode: 0o755 });
  const work = path.join(root, `.install-${randomBytes(6).toString("hex")}`);
  await fs.mkdir(work, { mode: 0o700 });
  try {
    const archive = path.join(work, asset.name);
    const unpack = path.join(work, "unpacked");
    await fs.mkdir(unpack, { mode: 0o700 });
    deps.log?.(`memory: downloading ai-memory ${version} (${asset.name})`);
    await (deps.download ?? ((url, file) => download(url, file)))(releaseUrl(asset, version), archive);
    const actual = await sha256File(archive);
    if (actual !== asset.sha256)
      throw new Error(`The download doesn't match the pinned checksum (got ${actual.slice(0, 12)}…)`);
    await (deps.extract ?? extractMember)(archive, unpack);
    const file = path.join(unpack, "ai-memory");
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("The archive's program isn't a plain file");
    await fs.chmod(file, 0o755);
    await (deps.verify ?? verifyVersion)(file, version);
    const target = releaseDir(home, version);
    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(unpack, target);
    deps.log?.(`memory: ai-memory ${version} installed`);
    return { installed: true, binary: releaseBinary(home, version), version };
  } finally {
    await fs.rm(work, { recursive: true, force: true });
  }
}

/** Removes the folders of releases other than the pinned one, once the pinned one is in place. */
export async function pruneOldReleases(home: string, keep = AI_MEMORY_VERSION): Promise<string[]> {
  const root = releaseRoot(home);
  const removed: string[] = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name === keep) continue;
    const dir = path.join(root, entry.name);
    // A half-made install is another process's work in progress unless it is old.
    if (entry.name.startsWith(".install-") && Date.now() - (await fs.stat(dir)).mtimeMs < 3_600_000) continue;
    await fs.rm(dir, { recursive: true, force: true });
    removed.push(entry.name);
  }
  return removed;
}
