// Installed Kinbot lives in $KINBOT_HOME/runtime, laid out like T3 Code's: one folder per
// version, a `current` link the service runs, and the version before it kept for a rollback.
// Releases are GitHub release assets checked against the release's SHA256SUMS.
import { createHash } from "node:crypto";
import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { appendFileSync, closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME } from "../shared/brand.mts"; // fork
import { updaterCommand } from "./fork-updater.mts"; // fork
import { binary } from "./fork-binaries.mts"; // fork: never a program a bot planted on PATH
import { homeForReading, readSetting, resolveHome } from "./fork-legacy.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
// fork: Kinbot releases come from its own repository, never Kinbot's.
export const REPO = "nitoba/kinbot";

export type Channel = "stable" | "preview";
type HeaderRecord = Headers | Record<string, string | undefined> | undefined;
type Reply<Body> = ({ ok: true; status: number; headers?: HeaderRecord } & Body) | { ok: false; status: number; headers?: HeaderRecord };
/** The parts of `fetch` this file uses, so a mirror or a test can stand in for it. */
export type FetchJson = (url: string, init?: RequestInit) => Promise<Reply<{ json(): Promise<unknown> }>>;
export type FetchBytes = (url: string, init?: RequestInit) => Promise<Reply<{ arrayBuffer(): Promise<ArrayBuffer> }>>;
/** The fields of a GitHub release (from the releases API) this file reads. */
interface GitHubRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  body?: string | null;
  html_url?: string | null;
  published_at?: string | null;
  assets?: { name: string; browser_download_url: string }[];
}
/** A release found by findRelease: its version, download links and what GitHub says about it. */
export interface Release {
  version: string;
  archive: string;
  /** Where the archive is under its old name, tried when `archive` isn't there: a mirror that has only an older release. */
  legacyArchive?: string;
  sums: string;
  notes: string;
  url: string;
  publishedAt: string | null;
}

export const packageRoot = path.resolve(here, "..");
export function currentVersion(root: string = packageRoot): string {
  // server/package.json carries the same version (pack-release writes both), for when only server/ is readable.
  for (const file of [path.join(root, "package.json"), path.join(root, "server", "package.json")]) {
    try { const version = JSON.parse(readFileSync(file, "utf8")).version; if (version) return version; } catch {}
  }
  return "0.0.0";
}

export function homeDir(env: NodeJS.ProcessEnv = process.env) {
  return homeForReading(resolveHome(env)); // fork: ~/.kinbot, KINBOT_HOME, or THREEBOT_HOME; `ensureHome` has moved ~/.threebot by now
}
export function runtimePaths(home: string = homeDir()) {
  const runtime = path.join(home, "runtime");
  return { home, runtime, versions: path.join(runtime, "versions"), current: path.join(runtime, "current"), previous: path.join(runtime, "previous") };
}

/** True when this copy runs from an installed runtime, so it can update itself. */
export function installedRuntime(root: string = packageRoot, home: string = homeDir()): boolean {
  // Compare real paths: Node resolves the running file's links (/tmp is /private/tmp on macOS).
  const real = (p: string) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
  return path.dirname(real(root)) === real(runtimePaths(home).versions);
}

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
export function compareVersions(a: string, b: string): number {
  const x = SEMVER.exec(String(a).replace(/^v/, "")), y = SEMVER.exec(String(b).replace(/^v/, ""));
  if (!x || !y) throw new Error(`Not a version: ${!x ? a : b}`);
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
  // 1.0.0-preview.1 comes before 1.0.0.
  if (!x[4] || !y[4]) return x[4] ? -1 : y[4] ? 1 : 0;
  return x[4].localeCompare(y[4], "en", { numeric: true });
}

export const assetName = (version: string) => `kinbot-${version}.tar.gz`;
/** What releases up to 0.2.0 call the archive. New releases carry it too (the same bytes), for the updaters of those versions. */
export const legacyAssetName = (version: string) => `threebot-${version}.tar.gz`;

function getHeader(headers: HeaderRecord, name: string): string | null {
  if (!headers) return null;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get(name);
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers as Record<string, string | undefined>)) {
    if (k.toLowerCase() === lower && typeof v === "string") return v;
  }
  return null;
}

interface ListReleasesOptions {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchJson;
  etag?: string | null;
  cached?: GitHubRelease[];
}

interface ListReleasesResult {
  releases: GitHubRelease[];
  etag: string | null;
}

/** GitHub's newest releases, drafts left out. Supports Conditional Requests via If-None-Match ETag to avoid rate limits. */
async function listReleases({ env = process.env, fetchImpl = fetch, etag, cached }: ListReleasesOptions = {}): Promise<ListReleasesResult> {
  const api = readSetting(env, "KINBOT_RELEASES_URL") || `https://api.github.com/repos/${REPO}/releases?per_page=30`;
  const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "kinbot-updater" };
  if (etag) headers["if-none-match"] = etag;
  const res = await fetchImpl(api, { headers });
  if (res.status === 304) {
    return { releases: cached ?? [], etag: etag ?? null };
  }
  if (!res.ok) {
    // GitHub answers an exhausted rate limit with 403 (and remaining 0) or 429; other 403s are not that.
    if (res.status === 429 || (res.status === 403 && getHeader(res.headers, "x-ratelimit-remaining") === "0")) {
      const reset = Number(getHeader(res.headers, "x-ratelimit-reset"));
      throw new Error(reset > 0 ? `GitHub API rate limit exceeded (resets at ${new Date(reset * 1000).toISOString()})` : `GitHub API rate limit exceeded (HTTP ${res.status})`);
    }
    throw new Error(`Couldn't list releases (HTTP ${res.status})`);
  }
  const newEtag = getHeader(res.headers, "etag"); // a list without one can't be revalidated
  const list = await res.json();
  const releases = Array.isArray(list) ? (list as GitHubRelease[]).filter((r) => r && typeof r.tag_name === "string" && !r.draft) : [];
  return { releases, etag: newEtag };
}

const releaseUrl = (r: GitHubRelease) => r.html_url ?? `https://github.com/${REPO}/releases/tag/v${r.tag_name.replace(/^v/, "")}`;

/** Pick the release to install from a listing: the newest on the channel, or an exact version. KINBOT_RELEASE_BASE_URL swaps the download host. */
function pickRelease(all: GitHubRelease[], { version, channel = "stable", env = process.env }: { version?: string; channel?: Channel; env?: NodeJS.ProcessEnv }): Release | null {
  const releases = all.filter((r) => channel === "preview" || !r.prerelease);
  const wanted = version ? releases.find((r) => r.tag_name.replace(/^v/, "") === String(version).replace(/^v/, "")) : releases
    .filter((r) => SEMVER.test(r.tag_name.replace(/^v/, "")))
    .sort((a, b) => compareVersions(b.tag_name, a.tag_name))[0];
  if (!wanted) return null;
  const v = wanted.tag_name.replace(/^v/, "");
  const mirror = readSetting(env, "KINBOT_RELEASE_BASE_URL");
  const base = mirror ? `${mirror.replace(/\/$/, "")}/v${v}` : null;
  const asset = (name: string) => base ? `${base}/${name}` : wanted.assets?.find((a) => a.name === name)?.browser_download_url;
  // A release from before the rename has only threebot-<v>.tar.gz; a mirror isn't listed, so it is asked for the new name first.
  const archive = asset(assetName(v)) ?? asset(legacyAssetName(v)), sums = asset("SHA256SUMS");
  if (!archive || !sums) return null;
  return { version: v, archive, ...(base ? { legacyArchive: asset(legacyAssetName(v))! } : {}), sums, notes: wanted.body ?? "", url: releaseUrl(wanted), publishedAt: wanted.published_at ?? null };
}

/** The release to install: the newest stable one, or an exact version. */
export async function findRelease({ version, channel = "stable", env = process.env, fetchImpl = fetch }: { version?: string; channel?: Channel; env?: NodeJS.ProcessEnv; fetchImpl?: FetchJson } = {}): Promise<Release | null> {
  const { releases } = await listReleases({ env, fetchImpl });
  return pickRelease(releases, { version, channel, env });
}

export function expectedSum(sumsText: string, name: string): string | null {
  for (const line of String(sumsText).split("\n")) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(.+)$/i);
    if (m && m[2].trim() === name) return m[1].toLowerCase();
  }
  return null;
}

async function download(url: string, fetchImpl: FetchBytes): Promise<Buffer> {
  const res = await fetchImpl(url, { headers: { "user-agent": "kinbot-updater" }, redirect: "follow" });
  if (!res.ok) throw new Error(`Download failed: ${url} (HTTP ${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}

/** What run() rejects with when the command fails: its exit code and output come along. */
export type RunError = Error & { code?: number | string | null; stdout?: string; stderr?: string };
const quoteCmdToken = (value: string) => `"${String(value).replace(/"/g, '""')}"`;

export function run(command: string, args: string[], options: SpawnOptions = {}): Promise<string> {
  // Windows only starts .cmd/.bat scripts through cmd.exe; spawn() rejects them with EINVAL.
  // `/d /s /c` with every token quoted keeps paths with spaces (C:\Users\Some Name) working.
  const viaCmd = process.platform === "win32" && !options.shell && /\.(cmd|bat)$/i.test(command);
  if (viaCmd) {
    // The outer pair is what `/s` strips, leaving the inner quoting untouched.
    const line = `"${[command, ...args].map(quoteCmdToken).join(" ")}"`;
    command = process.env.ComSpec || "cmd.exe";
    args = ["/d", "/s", "/c", line];
  }
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsVerbatimArguments: viaCmd, ...options });
    let out = "", err = "";
    child.stdout?.on("data", (d) => { out += d; });
    child.stderr?.on("data", (d) => { err += d; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(out) : reject(Object.assign(new Error(`${command} ${args.join(" ")} failed (${code}): ${(err || out).trim().slice(-800)}`), { code, stdout: out, stderr: err })));
  });
}

/** Download, verify and unpack a release into versions/<version>, with its server dependencies installed. */
export async function installRelease(release: Pick<Release, "version" | "archive" | "sums" | "legacyArchive">, { home = homeDir(), fetchImpl = fetch, log = () => {}, bun = "bun" }: { home?: string; fetchImpl?: FetchBytes; log?: (line: string) => void; bun?: string } = {}): Promise<string> {
  const paths = runtimePaths(home);
  const target = path.join(paths.versions, release.version);
  if (existsSync(path.join(target, ".install-complete"))) return target;
  await fs.mkdir(paths.versions, { recursive: true });
  log(`Downloading ${PRODUCT_NAME} ${release.version}`); // fork
  // fork: the archive under the name its URL says; a mirror that doesn't have the new name is asked for the old one.
  let archiveUrl = release.archive;
  const fetchArchive = async () => {
    try {
      return await download(archiveUrl, fetchImpl);
    } catch (error) {
      if (!release.legacyArchive || archiveUrl === release.legacyArchive || !/HTTP 404/.test(String(error))) throw error;
      archiveUrl = release.legacyArchive;
      return download(archiveUrl, fetchImpl);
    }
  };
  const [archive, sums] = await Promise.all([fetchArchive(), download(release.sums, fetchImpl)]);
  // The sum is the one the archive's own name has in SHA256SUMS; a release lists both names, one line each, the same sum.
  const archiveName = decodeURIComponent(path.posix.basename(new URL(archiveUrl).pathname));
  const sumsText = sums.toString("utf8");
  const expected = [archiveName, assetName(release.version), legacyAssetName(release.version)].map((name) => expectedSum(sumsText, name)).find(Boolean);
  if (!expected) throw new Error(`SHA256SUMS has no entry for ${archiveName}`);
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual !== expected) throw new Error(`Checksum mismatch for ${archiveName}: expected ${expected}, got ${actual}`);
  log(`Checksum OK (${actual.slice(0, 12)}…)`);
  const staging = await fs.mkdtemp(path.join(paths.versions, ".staging-"));
  try {
    const file = path.join(staging, assetName(release.version));
    await fs.writeFile(file, archive);
    await run(binary("tar"), ["-xzf", file, "-C", staging, "--strip-components=1"]); // fork: binary
    await fs.rm(file);
    const unpacked = currentVersion(staging);
    if (unpacked !== release.version) throw new Error(`The archive holds version ${unpacked}, not ${release.version}`);
    log("Installing server dependencies");
    // fork: Bun installs the server dependencies from server/bun.lock.
    await run(binary(bun), ["install", "--frozen-lockfile", "--production"], { cwd: path.join(staging, "server") }); // fork: binary
    await fs.writeFile(path.join(staging, ".install-complete"), new Date().toISOString() + "\n");
    await fs.rm(target, { recursive: true, force: true });
    await fs.rename(staging, target);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    throw error;
  }
  return target;
}

/**
 * logs/update.log. Every update writes its steps here, each line with the time, whoever started it:
 * `kinbot update` in a terminal, Settings → Updates, or the automatic update. `print` also shows the
 * line (the terminal); pass null to only write it down.
 */
// fork: KINBOT_HOME/logs is the bots' to write, so a link at the log's name is refused, never appended through.
const APPEND_NO_LINK = constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW ?? 0);
export const updateLogFile = (home: string = homeDir()) => path.join(home, "logs", "update.log");
export function updateLogger(home: string = homeDir(), { print = (line: string) => void process.stdout.write(line + "\n"), now = () => new Date() }: { print?: ((line: string) => void) | null; now?: () => Date } = {}) {
  const file = updateLogFile(home);
  return (line: string) => {
    print?.(line);
    // Written at once, so a line is down even when the process exits right after.
    try { mkdirSync(path.dirname(file), { recursive: true }); const fd = openSync(file, APPEND_NO_LINK, 0o644); try { appendFileSync(fd, `${now().toISOString()} ${line}\n`); } finally { closeSync(fd); } } catch {}
  };
}

/**
 * Start `kinbot update --yes <version>` in the background, the way Settings → Updates and the automatic
 * update do. It writes update.log itself (see updateLogger): on Linux systemd-run runs it with no
 * output of ours to write to, because systemd stops every process in the service's cgroup on restart,
 * so the updater has to run outside it. systemd-run also starts it with a clean environment, so pass
 * on what the updater needs.
 */
export function startUpdater(version: string, { preview = false, resume = false, cli = path.join(here, "cli.mjs"), env = process.env, platform = process.platform }: { preview?: boolean; resume?: boolean; cli?: string; env?: NodeJS.ProcessEnv; platform?: NodeJS.Platform } = {}): ChildProcess {
  const command = updaterCommand(version, { cli, preview, resume, env, platform }); // fork: on the runtime that runs the gateway, with its flags; `resume` finishes an update whose updater died
  const child = spawn(command[0], command.slice(1), { detached: true, stdio: "ignore", env });
  child.unref();
  return child;
}

async function swapLink(link: string, target: string) {
  const temp = `${link}.${process.pid}.tmp`;
  await fs.rm(temp, { force: true });
  if (process.platform === "win32") await fs.symlink(target, temp, "junction");
  else await fs.symlink(target, temp);
  if (process.platform === "win32") {
    await fs.rm(link, { force: true, recursive: true });
    await fs.rename(temp, link);
  } else {
    await fs.rename(temp, link); // rename over a link is never missing.
  }
}
export async function readLink(link: string): Promise<string | null> {
  try { return path.resolve(path.dirname(link), await fs.readlink(link)); } catch { return null; }
}

/** Point `current` at a version and remember the one it replaces. Returns that previous folder. */
export async function activate(versionDir: string, home: string = homeDir()): Promise<string | null> {
  const paths = runtimePaths(home);
  await fs.mkdir(paths.runtime, { recursive: true });
  const before = await readLink(paths.current);
  if (before && path.resolve(before) !== path.resolve(versionDir)) await swapLink(paths.previous, before);
  await swapLink(paths.current, versionDir);
  return before;
}

/** fork: The version `rollback` would go back to; throws when there is none. Ask it before stopping anything, since it is the part that can say no. */
export async function previousVersionDir(home: string = homeDir()): Promise<string> {
  const previous = await readLink(runtimePaths(home).previous);
  if (!previous || !existsSync(previous)) throw new Error("There is no earlier version to go back to.");
  return previous;
}

/** Undo the last activate. */
export async function rollback(home: string = homeDir()): Promise<string> {
  const paths = runtimePaths(home);
  const previous = await previousVersionDir(home);
  await swapLink(paths.current, previous);
  await fs.rm(paths.previous, { force: true });
  return previous;
}

/** fork: Put `current` back on `versionDir`, a version we know, and forget `previous`. Safe to run twice, which `rollback` is not: an update that died mid-rollback is finished by running it again. */
export async function returnTo(versionDir: string, home: string = homeDir()): Promise<void> {
  const paths = runtimePaths(home);
  if ((await readLink(paths.current)) !== path.resolve(versionDir)) await swapLink(paths.current, versionDir);
  await fs.rm(paths.previous, { force: true });
}

/** Remove versions other than current and previous. */
export async function prune(home: string = homeDir()): Promise<string[]> {
  const paths = runtimePaths(home);
  const keep = new Set([await readLink(paths.current), await readLink(paths.previous)].filter(Boolean).map((p) => path.resolve(p!)));
  const removed: string[] = [];
  for (const name of await fs.readdir(paths.versions).catch(() => [])) {
    const dir = path.resolve(paths.versions, name);
    if (keep.has(dir)) continue;
    await fs.rm(dir, { recursive: true, force: true });
    removed.push(name);
  }
  return removed;
}

export const channelFor = (version: string): Channel => String(version).includes("-") ? "preview" : "stable";

/**
 * What the app shows in Settings → Updates, and the footer's update button. The answer is stored and
 * reused until it is `ttlMs` old, so any number of tabs costs one GitHub call per period; concurrent
 * callers share one request. A failed check keeps the last good answer and waits longer each time
 * (up to `maxBackoffMs`) before trying again. A preview install follows previews.
 */
/** A release as the app shows it. `notes` is the raw release body, which the app parses as untrusted text. */
export interface ReleaseInfo { version: string; url: string; notes: string; publishedAt: string | null }
// Enough for the full changelog of a big release; the app shows at most 100 of its changes.
const MAX_NOTES = 60_000;
const releaseInfo = (r: { version: string; url: string; notes: string; publishedAt: string | null }): ReleaseInfo => ({ version: r.version, url: r.url, notes: r.notes.slice(0, MAX_NOTES), publishedAt: r.publishedAt });
export interface UpdateStatus {
  latest: ReleaseInfo | null;
  /** The release this copy runs, for "what changed" after an update. Null when GitHub doesn't list it (a dev build). */
  current: ReleaseInfo | null;
  updateAvailable: boolean;
  error: string | null;
  checkedAt: string | null;
}
/** How often the gateway looks for a release. With an ETag an unchanged list costs no rate limit. */
export const DEFAULT_UPDATE_INTERVAL_MS = 15 * 60 * 1000;
/** ±15% on each wait, so gateways started together don't keep asking GitHub at the same moment. */
export const DEFAULT_UPDATE_JITTER_RATIO = 0.15;

export function createUpdateChecker({
  env = process.env,
  fetchImpl = fetch,
  ttlMs = DEFAULT_UPDATE_INTERVAL_MS,
  maxBackoffMs = 2 * 60 * 60 * 1000,
  version = currentVersion(),
  now = Date.now,
  jitterRatio = 0,
  random = Math.random,
}: {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchJson;
  ttlMs?: number;
  maxBackoffMs?: number;
  version?: string;
  now?: () => number;
  jitterRatio?: number;
  random?: () => number;
} = {}) {
  const channel = channelFor(version);
  let value: UpdateStatus = { latest: null, current: null, updateAvailable: false, error: null, checkedAt: null };
  let nextAt = 0, failures = 0, inflight: Promise<UpdateStatus> | null = null, inflightForced = false;
  let lastEtag: string | null = null, cachedReleases: GitHubRelease[] = [];

  const intervalWithJitter = (baseMs: number) => {
    if (jitterRatio <= 0) return baseMs;
    const factor = 1 + (random() * 2 - 1) * jitterRatio;
    return Math.round(baseMs * factor);
  };

  // A forced check ("Check now") asks for the whole list: no If-None-Match, so nothing cached answers it.
  const refresh = async (force: boolean): Promise<UpdateStatus> => {
    const at = now();
    try {
      const { releases: all, etag } = await listReleases({ env, fetchImpl, etag: force ? null : lastEtag, cached: cachedReleases });
      lastEtag = etag;
      cachedReleases = all;
      const latest = pickRelease(all, { channel, env });
      // The running release needs no download links, only its notes.
      const mine = all.find((r) => r.tag_name.replace(/^v/, "") === version);
      const current = mine ? releaseInfo({ version, url: releaseUrl(mine), notes: mine.body ?? "", publishedAt: mine.published_at ?? null }) : null;
      value = { latest: latest && releaseInfo(latest), current, updateAvailable: Boolean(latest && compareVersions(latest.version, version) > 0), error: null, checkedAt: new Date(at).toISOString() };
      failures = 0;
      nextAt = at + intervalWithJitter(ttlMs);
    } catch (error) {
      value = { ...value, error: error instanceof Error ? error.message : String(error), checkedAt: new Date(at).toISOString() };
      const backoff = Math.min(ttlMs * 2 ** failures++, maxBackoffMs);
      nextAt = at + intervalWithJitter(backoff);
    }
    return value;
  };
  return async function check({ force = false }: { force?: boolean } = {}): Promise<UpdateStatus> {
    if (!force && now() < nextAt) return value;
    if (inflight && (inflightForced || !force)) return inflight;
    // A forced check doesn't take a conditional check's (possibly 304) answer: it runs after it.
    const run: Promise<UpdateStatus> = (inflight ?? Promise.resolve()).then(() => refresh(force)).finally(() => {
      if (inflight === run) { inflight = null; inflightForced = false; }
    });
    inflight = run;
    inflightForced = force;
    return run;
  };
}

/**
 * Keep a checker's stored answer fresh with nobody asking: look now, then every `everyMs`. Each look
 * only reaches GitHub when the checker says a check is due. Returns a function that stops it.
 */
export function startUpdateChecks(check: () => unknown, { everyMs = 60 * 1000 }: { everyMs?: number } = {}): () => void {
  const tick = () => void check();
  tick();
  const timer = setInterval(tick, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
