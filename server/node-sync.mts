// Peer-to-peer Kinbot state sync over HTTPS (Tailscale or paired peer URLs).
// Replicates portable Bot state (bot.json, AGENTS.md, memory/, library/, last-context.md),
// .botapp/ shared JSON files, and vault.enc (encrypted ciphertext only!) between Kinbot nodes so
// any online node (e.g. Air M5) can take over seamlessly if the NAS goes down.
// A bot whose memory was put in two parts (own-memory.mts) keeps its instructions and its memory to that computer, for good: they are
// neither given nor taken (`apart`), and the others are told so. Each of them goes on with what it had. One that has no instructions of the
// bot's yet (linked later) is given them once, with only what everybody may know of the memory (`offer`), or it would be a bot with none.
// `AGENTS.md` says what the bot remembers too, and two computers may remember different things: it is compared and sent without that
// (`withoutOwnMemory`), and whoever receives it puts its own there. A Kinbot from before this has it whole, as it always did.
// Conflict rule:
// - For `.bot/bot.json`: higher `placementEpoch` always wins, then `updatedAt`, then `mtimeMs`.
// - For all other files: different SHA-256 -> newer `mtimeMs` wins.
import { isUtf8 } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { withFileLock } from "./file-lock.mts";
import { raisesDefaultToFull } from "../shared/access-level.mts";
import { splitManaged, withOwnMemory, withoutOwnMemory } from "./bot-template.mts";
import { safeOrigin } from "./machines.mts";
import { readMarks, type MemoryLines, type MemoryMarks } from "./memory-sync-lines.mts";
import { replaceMemory } from "./memory-write.mts";
import { writeInside } from "./safe-write.mts";
import { readWhole } from "./written-over.mts";

export type ClusterPeer = {
  id: string;
  label: string;
  url: string;
  lastSyncedAt: string | null;
  lastError: string | null;
};

export type ClusterConfig = {
  clusterId: string;
  clusterToken: string;
  peers: ClusterPeer[];
};

export type SyncFileEntry = {
  /** POSIX-style relative path under botsRoot (or "vault.enc" for the encrypted vault). */
  path: string;
  sha256: string;
  size: number;
  mtimeMs: number;
  /** For `.bot/bot.json`: monotonic placement epoch so failover cleanly supersedes stale hosts. */
  epoch?: number;
};

type JoinTicket = { code: string; expiresAt: number };
type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

const MAX_SYNC_FILE_BYTES = 10 * 1024 * 1024; // 10 MB per replicated file
const JOIN_CODE_TTL_MS = 10 * 60_000;
const BOTAPP_SYNC_FILES = new Set([
  "settings.json",
  "shared-memory.md",
  "projects.json",
  "rooms.json",
  "routine-alerts.json",
  "push.json",
  "mcp-fleet.json",
]);

/**
 * (#306) Which organizations the machine that changed them last has (organizations-guard.mts). `organizations.db` stays in
 * each machine's keys: this tells another machine, ahead of the Vault, that it can't tell their items apart.
 */
const ORGANIZATIONS_MARKER = "organizations.json";

const failure = (message: string, status = 400) => Object.assign(new Error(message), { status });

function eqSecret(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Validate a relative sync path so peers can never escape botsRoot or touch host secrets. */
export function isAllowedSyncPath(rel: string): boolean {
  if (!rel || rel.startsWith("/") || rel.includes("\\") || rel.includes("..")) return false;
  if (rel === "vault.enc") return true;
  if (rel.startsWith(".botapp/")) {
    const name = rel.slice(".botapp/".length);
    return !name.includes("/") && (BOTAPP_SYNC_FILES.has(name) || name === ORGANIZATIONS_MARKER);
  }
  // Portable Bot folder files: `<slug>/<subpath>`
  const parts = rel.split("/");
  if (parts.length < 2) return false;
  const [slug, ...rest] = parts;
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return false;
  const sub = rest.join("/");
  if (sub === ".bot/bot.json" || sub === ".bot/last-context.md" || sub === "AGENTS.md") return true;
  if (sub.startsWith("memory/") || sub.startsWith("library/")) {
    return (
      !sub.endsWith(".tmp") &&
      !rest.some((seg) => seg === ".git" || seg === "node_modules" || seg === "" || seg === ".")
    );
  }
  return false;
}

const BOT_FILE = /^([^/]+)\/\.bot\/bot\.json$/u;
const INSTRUCTIONS_OF = /^([^/]+)\/AGENTS\.md$/u;
const MEMORY_OF = /^([^/]+)\/memory\/MEMORY\.md$/u;
/** The files in the order they go, with the new bots' own (`bot.json`, which makes them bots) after everything they come with. */
const botsLast = (files: readonly SyncFileEntry[], isNew: (rel: string) => boolean) => {
  const last = files.filter(({ path: rel }) => BOT_FILE.test(rel) && isNew(rel));
  return [...files.filter((file) => !last.includes(file)), ...last];
};

/** Whose instructions or memory a path is; null for anything else of a bot's, which is synced all the same. */
export function memoryPathOf(rel: string): string | null {
  return /^([^/]+)\/(?:AGENTS\.md|memory\/.+)$/u.exec(rel)?.[1] ?? null;
}

function resolveSyncTarget(botsRoot: string, vaultFile: string, rel: string): string {
  if (rel === "vault.enc") return vaultFile;
  return path.join(botsRoot, ...rel.split("/"));
}

async function hashFile(
  file: string,
): Promise<{ sha256: string; size: number; mtimeMs: number; bytes: Buffer } | null> {
  const info = await lstat(file).catch(() => null);
  if (!info || !info.isFile() || info.isSymbolicLink() || info.size > MAX_SYNC_FILE_BYTES) return null;
  const bytes = await readWhole(file);
  return {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
    // Node 22 saves half of all dates a millionth of a second short: rounded down, the file would look older than the one it came from.
    mtimeMs: Math.round(info.mtimeMs),
    bytes,
  };
}

const shaOf = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const bareOf = (bytes: Buffer) => (isUtf8(bytes) ? Buffer.from(withoutOwnMemory(bytes.toString("utf8"))) : bytes);
/** The memory block Kinbot's part of `AGENTS.md` has now. */
const blockIn = (text: string) =>
  /^<memory>\n[\s\S]*?^<\/memory>$/mu.exec(splitManaged(text)?.managed ?? "")?.[0] ?? "";

async function walkDir(dir: string, prefix: string, out: string[]) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isSymbolicLink() || entry.name.startsWith(".") || entry.name.endsWith(".tmp")) continue;
    const rel = `${prefix}/${entry.name}`;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walkDir(full, rel, out);
    else if (entry.isFile() && isAllowedSyncPath(rel)) out.push(rel);
  }
}

/**
 * Full access as the default is confirmed by the owner on the machine whose bots it reaches (their levels aren't synced, so the
 * list confirmed elsewhere isn't this one's, #224). A settings.json from another machine may lower this one's default, never raise it.
 */
function keepDefaultAccess(incoming: Buffer, local: Buffer | undefined): Buffer {
  const parse = (bytes: Buffer | undefined): { autoReview?: boolean } | null => {
    try {
      const parsed: unknown = JSON.parse(bytes?.toString("utf8") ?? "");
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  const next = parse(incoming);
  if (!next || !raisesDefaultToFull(parse(local), next)) return incoming;
  return Buffer.from(JSON.stringify({ ...next, autoReview: true }, null, 2) + "\n");
}

export function createNodeSync({
  botsRoot,
  appDir,
  vaultFile,
  vaultKeyFile,
  sessionSecretFile,
  onJoined,
  beforeManifest,
  applyFile,
  onApplied,
  apart = () => false,
  offer = async () => null,
  onApart = () => {},
  lines = null,
  memoryBlock = async () => null,
  fetcher = fetch,
  now = Date.now,
}: {
  botsRoot: string;
  appDir: string;
  vaultFile: string;
  vaultKeyFile: string;
  sessionSecretFile: string;
  onJoined?: () => Promise<unknown>;
  beforeManifest?: () => Promise<unknown>;
  /** SQLite stores serialize compare, replacement, and cache reload with their local writers. */
  applyFile?: (path: string, write: () => Promise<boolean>) => Promise<boolean>;
  onApplied?: (paths: string[]) => Promise<unknown> | unknown;
  /** Whether a bot's instructions and memory are this computer's alone. */
  apart?: (slug: string) => boolean;
  /** What another computer may have of such a bot's `AGENTS.md`, given the file; null: nothing now. */
  offer?: (slug: string, text: string) => Promise<string | null>;
  /** Told, at each sync, which bots a peer keeps so. */
  onApart?: (peer: ClusterPeer, slugs: readonly string[]) => void;
  /** What two computers say of the lines of a bot's memory (memory-sync-lines.mts); without it, its newest file wins, as any other. */
  lines?: MemoryLines | null;
  /** What `AGENTS.md` says here of a bot's memory; null for a bot that isn't here yet. */
  memoryBlock?: (slug: string) => Promise<string | null>;
  fetcher?: FetchFn;
  now?: () => number;
}) {
  const configFile = path.join(appDir, "machines", "cluster.json");
  let ticket: JoinTicket | null = null;
  /** What each computer and this one said of a bot's memory when the two were last put together: nothing is asked again until one changes. */
  const joinedAs = new Map<string, string>();
  let cachedConfig: ClusterConfig | null = null;

  async function loadConfig(): Promise<ClusterConfig> {
    if (cachedConfig) return cachedConfig;
    const raw = await readFile(configFile, "utf8").catch(() => null);
    if (cachedConfig) return cachedConfig; // Another caller may have initialized it during the read.
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as ClusterConfig;
        if (parsed?.clusterId && parsed?.clusterToken) {
          cachedConfig = {
            clusterId: parsed.clusterId,
            clusterToken: parsed.clusterToken,
            peers: Array.isArray(parsed.peers) ? parsed.peers : [],
          };
          return cachedConfig;
        }
      } catch {}
    }
    cachedConfig = {
      clusterId: randomBytes(12).toString("hex"),
      clusterToken: randomBytes(32).toString("hex"),
      peers: [],
    };
    await saveConfig(cachedConfig);
    return cachedConfig;
  }

  async function saveConfig(cfg: ClusterConfig) {
    cachedConfig = cfg;
    await mkdir(path.dirname(configFile), { recursive: true, mode: 0o700 });
    await withFileLock(configFile, async () => {
      const tmp = `${configFile}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
      await rename(tmp, configFile);
    });
  }

  async function verifyBearer(header: string | undefined): Promise<boolean> {
    if (!header?.startsWith("Bearer ")) return false;
    const cfg = await loadConfig();
    return eqSecret(header.slice(7).trim(), cfg.clusterToken);
  }

  /** Mint a one-time 10-minute join code to pair another Kinbot node into this cluster. */
  async function createJoinCode(): Promise<{ code: string; expiresAt: string; clusterId: string }> {
    const cfg = await loadConfig();
    const raw = randomBytes(9).toString("hex").toUpperCase();
    const code = `TB-${raw.slice(0, 6)}-${raw.slice(6, 12)}-${raw.slice(12, 18)}`;
    const expiresAt = now() + JOIN_CODE_TTL_MS;
    ticket = { code, expiresAt };
    return { code, expiresAt: new Date(expiresAt).toISOString(), clusterId: cfg.clusterId };
  }

  /** Redeem a join code from a joining peer, transferring cluster token + vault key + session secret. */
  async function redeemJoinCode(input: { code: string; id: string; label: string; url: string }) {
    const code = String(input?.code ?? "").trim();
    if (!ticket || now() > ticket.expiresAt || !eqSecret(code, ticket.code)) {
      throw failure("Invalid or expired node join code.", 401);
    }
    const origin = safeOrigin(input.url);
    if (!origin) throw failure("Peer URL must be HTTPS or loopback HTTP.");
    ticket = null; // One-time use
    const cfg = await loadConfig();
    const peer: ClusterPeer = {
      id: String(input.id || origin),
      label: String(input.label || new URL(origin).hostname),
      url: origin,
      lastSyncedAt: null,
      lastError: null,
    };
    cfg.peers = [...cfg.peers.filter((p) => p.url !== origin && p.id !== peer.id), peer];
    await saveConfig(cfg);
    const vaultKeyBase64 = existsSync(vaultKeyFile) ? (await readFile(vaultKeyFile)).toString("base64") : null;
    const sessionSecret = existsSync(sessionSecretFile) ? (await readFile(sessionSecretFile, "utf8")).trim() : null;
    return { clusterId: cfg.clusterId, clusterToken: cfg.clusterToken, vaultKeyBase64, sessionSecret };
  }

  /** Join an existing Kinbot node using its one-time join code, bootstrapping Vault + session parity. */
  async function joinPeer({
    peerUrl,
    code,
    self,
  }: {
    peerUrl: string;
    code: string;
    self: { id: string; label: string; url: string };
  }) {
    const origin = safeOrigin(peerUrl);
    if (!origin) throw failure("Peer URL must be HTTPS or loopback HTTP.");
    const res = await fetcher(`${origin}/api/cluster/redeem`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: code.trim(), ...self }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || typeof body?.clusterToken !== "string") {
      throw failure(body?.error ?? `Peer refused join (HTTP ${res.status})`, res.status === 401 ? 401 : 502);
    }
    const cfg = await loadConfig();
    cfg.clusterId = String(body.clusterId ?? cfg.clusterId);
    cfg.clusterToken = body.clusterToken;
    const peer: ClusterPeer = {
      id: String(body.peerId ?? new URL(origin).hostname),
      label: String(body.peerLabel ?? new URL(origin).hostname),
      url: origin,
      lastSyncedAt: null,
      lastError: null,
    };
    cfg.peers = [...cfg.peers.filter((p) => p.url !== origin), peer];
    await saveConfig(cfg);

    // Bootstrap vault key when this node has no vault yet (or an empty one) so Vault survives failover.
    if (typeof body.vaultKeyBase64 === "string" && body.vaultKeyBase64 && !existsSync(vaultFile)) {
      await mkdir(path.dirname(vaultKeyFile), { recursive: true, mode: 0o700 });
      await writeFile(vaultKeyFile, Buffer.from(body.vaultKeyBase64, "base64"), { mode: 0o600 });
    }
    if (typeof body.sessionSecret === "string" && body.sessionSecret) {
      await mkdir(path.dirname(sessionSecretFile), { recursive: true });
      await writeFile(sessionSecretFile, body.sessionSecret, { mode: 0o600 });
    }
    await onJoined?.();
    const synced = await syncWithPeer(peer).catch((e) => ({ pulled: 0, pushed: 0, error: (e as Error).message }));
    return { clusterId: cfg.clusterId, peer, synced };
  }

  const memoryBot = (slug: string) => ({ slug, botDir: path.join(botsRoot, slug) });
  /**
   * A file as another computer may have it; null for one that isn't there, or a bot's memory that isn't sent now (`held`). `bare`: the
   * instructions without what the bot remembers.
   */
  async function sentFile(rel: string, bare: boolean): ReturnType<typeof hashFile> {
    const file = await hashFile(resolveSyncTarget(botsRoot, vaultFile, rel));
    if (file && bare && INSTRUCTIONS_OF.test(rel)) {
      const bytes = bareOf(file.bytes);
      return { bytes, sha256: shaOf(bytes), size: bytes.length, mtimeMs: file.mtimeMs };
    }
    const slug = MEMORY_OF.exec(rel)?.[1];
    if (!file || !slug || !lines) return file;
    return (await lines.sent(memoryBot(slug), file.bytes.toString("utf8"))).held ? null : file;
  }

  /** Beside the manifest: what is known here of each line of the bots' memories, the bots whose memory isn't sent now, and the ones that remember nothing new. */
  async function memories(): Promise<{ memory: Record<string, MemoryMarks>; held: string[]; closed: string[] }> {
    const memory: Record<string, MemoryMarks> = {};
    const [held, closed]: string[][] = [[], []];
    for (const entry of lines ? await readdir(botsRoot, { withFileTypes: true }).catch(() => []) : []) {
      const file = entry.isDirectory() ? await hashFile(path.join(botsRoot, entry.name, "memory", "MEMORY.md")) : null;
      if (!file || apart(entry.name) || !existsSync(path.join(botsRoot, entry.name, ".bot", "bot.json"))) continue;
      const sent = await lines!.sent(memoryBot(entry.name), file.bytes.toString("utf8"));
      if (!sent.takes) closed!.push(entry.name);
      if (sent.held) held!.push(entry.name);
      else if (sent.marks) memory[entry.name] = sent.marks;
    }
    return { memory, held: held!, closed: closed! };
  }

  /** Build a manifest of all portable replicated files on this node. `bare`: for a Kinbot that asked for it so. */
  async function manifest({ bare = false } = {}): Promise<SyncFileEntry[]> {
    await beforeManifest?.();
    const relPaths: string[] = [];
    // First: a peer pulls in this order, so it knows about the organizations before it gets their Vault items.
    if (existsSync(path.join(appDir, ORGANIZATIONS_MARKER))) relPaths.push(`.botapp/${ORGANIZATIONS_MARKER}`);
    if (existsSync(vaultFile)) relPaths.push("vault.enc");
    for (const name of BOTAPP_SYNC_FILES) {
      const full = path.join(appDir, name);
      if (existsSync(full)) relPaths.push(`.botapp/${name}`);
    }
    const botDirs = await readdir(botsRoot, { withFileTypes: true }).catch(() => []);
    for (const entry of botDirs) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(entry.name)) continue;
      const dir = path.join(botsRoot, entry.name);
      const botJson = path.join(dir, ".bot", "bot.json");
      if (!existsSync(botJson)) continue;
      relPaths.push(`${entry.name}/.bot/bot.json`);
      if (existsSync(path.join(dir, ".bot", "last-context.md"))) relPaths.push(`${entry.name}/.bot/last-context.md`);
      if (existsSync(path.join(dir, "AGENTS.md"))) relPaths.push(`${entry.name}/AGENTS.md`);
      await walkDir(path.join(dir, "memory"), `${entry.name}/memory`, relPaths);
      await walkDir(path.join(dir, "library"), `${entry.name}/library`, relPaths);
    }

    const entries: SyncFileEntry[] = [];
    for (const rel of relPaths) {
      const hashed = await sentFile(rel, bare);
      if (!hashed) continue;
      if (!hashed.size && rel.endsWith("/last-context.md")) continue; // nothing said yet (people-lock.mts makes it)
      let epoch: number | undefined;
      if (rel.endsWith("/.bot/bot.json")) {
        try {
          const parsed = JSON.parse(hashed.bytes.toString("utf8"));
          if (typeof parsed?.placementEpoch === "number") epoch = parsed.placementEpoch;
        } catch {}
      }
      entries.push({
        path: rel,
        sha256: hashed.sha256,
        size: hashed.size,
        mtimeMs: hashed.mtimeMs,
        ...(epoch !== undefined ? { epoch } : {}),
      });
    }
    return entries.filter((entry) => !keptHere(entry.path)); // a split may have begun since the first was read
  }

  const keptHere = (rel: string) => {
    const slug = memoryPathOf(rel);
    return slug !== null && apart(slug);
  };
  /** The bots here that are so. */
  async function apartHere(): Promise<string[]> {
    const dirs = await readdir(botsRoot, { withFileTypes: true }).catch(() => []);
    return dirs.filter((entry) => entry.isDirectory() && apart(entry.name)).map((entry) => entry.name);
  }

  type SyncFile = { bytes: Buffer; mtimeMs: number; sha256: string };
  /** The instructions of a bot kept here, for a computer that has none. */
  async function offered(slug: string): Promise<SyncFile | null> {
    const file = await hashFile(path.join(botsRoot, slug, "AGENTS.md"));
    const text = file && (await offer(slug, file.bytes.toString("utf8")).catch(() => null));
    if (!text) return null;
    const bytes = Buffer.from(text);
    return { bytes, mtimeMs: file.mtimeMs, sha256: createHash("sha256").update(bytes).digest("hex") };
  }
  /** Those, as a manifest lists files: beside it, since an older Kinbot would take one over its own. */
  async function offers(): Promise<SyncFileEntry[]> {
    const found: SyncFileEntry[] = [];
    for (const slug of await apartHere()) {
      const file = existsSync(path.join(botsRoot, slug, ".bot", "bot.json")) ? await offered(slug) : null;
      if (file)
        found.push({ path: `${slug}/AGENTS.md`, sha256: file.sha256, size: file.bytes.length, mtimeMs: file.mtimeMs });
    }
    return found;
  }

  async function readSyncFile(rel: string, { bare = false } = {}): Promise<SyncFile | null> {
    if (!isAllowedSyncPath(rel)) throw failure("Forbidden sync path", 403);
    if (keptHere(rel) && rel.endsWith("/AGENTS.md")) return offered(rel.split("/")[0]!);
    const hashed = await sentFile(rel, bare);
    if (keptHere(rel)) return null; // asked after the read: a split that began meanwhile counts
    return hashed ? { bytes: hashed.bytes, mtimeMs: hashed.mtimeMs, sha256: hashed.sha256 } : null;
  }

  /** Decide whether an incoming file version should replace the local copy. */
  function incomingWins(
    local: SyncFileEntry | undefined,
    incoming: Pick<SyncFileEntry, "sha256" | "mtimeMs" | "epoch">,
  ): boolean {
    if (!local) return true;
    if (local.sha256 === incoming.sha256) return false;
    const localEpoch = local.epoch ?? 0;
    const incomingEpoch = incoming.epoch ?? 0;
    if (incomingEpoch !== localEpoch) return incomingEpoch > localEpoch;
    // SQLite snapshots may commit on two machines in the same millisecond.
    if (
      incoming.mtimeMs === local.mtimeMs &&
      (local.path === ".botapp/rooms.json" || local.path === ".botapp/projects.json")
    ) {
      return incoming.sha256 > local.sha256;
    }
    return incoming.mtimeMs > local.mtimeMs;
  }

  /** `first`: only where there is none. */
  async function applyIncomingFile(
    rel: string,
    bytes: Buffer,
    mtimeMs: number,
    epoch?: number,
    { first = false, marks = null }: { first?: boolean; marks?: MemoryMarks | null } = {},
  ): Promise<boolean> {
    if (!isAllowedSyncPath(rel)) throw failure("Forbidden sync path", 403);
    if (bytes.length > MAX_SYNC_FILE_BYTES) throw failure("File exceeds sync size limit", 413);
    const full = resolveSyncTarget(botsRoot, vaultFile, rel);
    const write = async () =>
      !(first && existsSync(full)) &&
      (INSTRUCTIONS_OF.test(rel) && !first
        ? await writeInstructions(full, rel, bytes, mtimeMs)
        : ((await joinMemory(full, rel, bytes, marks)) ??
          (await writeIncomingFile(full, rel, bytes, mtimeMs, epoch, marks))));
    return withFileLock(full, () => (applyFile ? applyFile(rel, write) : write()));
  }

  /** A bot's memory put together with another computer's, line by line. Whether it changed; null when it is a file like any other. */
  async function joinMemory(
    full: string,
    rel: string,
    bytes: Buffer,
    marks: MemoryMarks | null,
  ): Promise<boolean | null> {
    const slug = MEMORY_OF.exec(rel)?.[1];
    const local = slug && lines ? await hashFile(full) : null;
    if (!slug || !local || !isUtf8(bytes) || !isUtf8(local.bytes)) return null;
    if (keptHere(rel)) return false;
    // A file that comes whole doesn't go over one with something nobody looked at yet, or whose lines nobody can tell about.
    if (!marks) return (await lines!.sent(memoryBot(slug), local.bytes.toString("utf8"))).held ? false : null;
    return lines!.joined(memoryBot(slug), bytes.toString("utf8"), marks).catch(() => false);
  }

  /** Another computer's instructions of a bot, with what it remembers here. */
  async function writeInstructions(full: string, rel: string, bytes: Buffer, mtimeMs: number): Promise<boolean> {
    if (keptHere(rel)) return false; // an older Kinbot still sends its own
    const local = await hashFile(full);
    const time = new Date(mtimeMs);
    if (local && local.mtimeMs >= mtimeMs) return false;
    if (local && bareOf(local.bytes).equals(bareOf(bytes))) {
      await utimes(full, time, time); // or an older Kinbot, whose memory is in it, would send it again each time
      return false;
    }
    const had = local && isUtf8(local.bytes) ? blockIn(local.bytes.toString("utf8")) : "";
    const block = await memoryBlock(rel.split("/")[0]!).catch(() => had); // it can't be told now: as it was
    const text = isUtf8(bytes) ? Buffer.from(withOwnMemory(bytes.toString("utf8"), block ?? had)) : bytes;
    await mkdir(path.dirname(full), { recursive: true });
    // The open sessions of its conversations with people have it mounted: written over then, not replaced.
    await writeInside(path.join(botsRoot, rel.split("/")[0]!), full, text, 0o600);
    await utimes(full, time, time);
    return true;
  }

  async function writeIncomingFile(
    full: string,
    rel: string,
    bytes: Buffer,
    mtimeMs: number,
    epoch?: number,
    marks: MemoryMarks | null = null,
  ) {
    const local = await hashFile(full);
    if (keptHere(rel)) return false; // an older Kinbot still sends its own
    let localEpoch: number | undefined;
    if (local && rel.endsWith("/.bot/bot.json")) {
      try {
        const parsed = JSON.parse(local.bytes.toString("utf8"));
        if (typeof parsed?.placementEpoch === "number") localEpoch = parsed.placementEpoch;
      } catch {}
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const shouldWrite = incomingWins(
      local
        ? { path: rel, sha256: local.sha256, size: local.size, mtimeMs: local.mtimeMs, epoch: localEpoch }
        : undefined,
      { sha256, mtimeMs, epoch },
    );
    if (!shouldWrite) return false;
    await mkdir(path.dirname(full), { recursive: true });
    // The sender's time even then: a newer one would push this machine's default back to it.
    const time = new Date(mtimeMs);
    if (rel.endsWith("/AGENTS.md") || rel.endsWith("/.bot/last-context.md")) {
      // The open sessions of its conversations with people have it mounted: written over then, not replaced.
      await writeInside(path.join(botsRoot, rel.split("/")[0]!), full, bytes, 0o600);
      await utimes(full, time, time);
      return true;
    }
    const isMemory = /^[^/]+\/memory\/MEMORY\.md$/u.test(rel) || rel === ".botapp/shared-memory.md";
    // What isn't text all through goes as it is, below: read as text, its bytes would change.
    if (local && isMemory && isUtf8(bytes) && isUtf8(local.bytes)) {
      const root = rel.startsWith(".botapp/") ? null : path.join(botsRoot, rel.split("/")[0]!);
      const text = bytes.toString("utf8");
      // What came in here since the two were compared is joined, and the file is then newer than the sender's. The date goes with the
      // swap: put on after it, a line written in between would look as old as the sender's, and never be sent.
      await replaceMemory({ file: full, root, mode: 0o600 }, local.bytes.toString("utf8"), text, { mtime: time });
      await arrived(rel, marks);
      return true;
    }
    const tmp = `${full}.${process.pid}.sync.tmp`;
    await writeFile(tmp, rel === ".botapp/settings.json" ? keepDefaultAccess(bytes, local?.bytes) : bytes, {
      mode: 0o600,
    });
    await utimes(tmp, time, time);
    await rename(tmp, full);
    await arrived(rel, marks);
    return true;
  }
  const arrived = async (rel: string, marks: MemoryMarks | null) => {
    const slug = MEMORY_OF.exec(rel)?.[1];
    if (slug && lines) await lines.arrived(memoryBot(slug), marks).catch(() => {}); // the next look has it
  };

  /** Bidirectional sync with one peer node: pulls newer files and pushes our newer files. */
  async function syncWithPeer(peer: ClusterPeer): Promise<{ pulled: number; pushed: number }> {
    const cfg = await loadConfig();
    const headers = { authorization: `Bearer ${cfg.clusterToken}` };
    const manifestRes = await fetcher(`${peer.url}/api/cluster/manifest?bare=1`, {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers,
    });
    if (!manifestRes.ok) throw new Error(`Peer manifest HTTP ${manifestRes.status}`);
    const said = (await manifestRes.json()) as {
      files?: SyncFileEntry[];
      apart?: unknown;
      offers?: SyncFileEntry[];
      memory?: unknown;
      held?: unknown;
      closed?: unknown;
      bare?: unknown;
    } | null;
    /** What the other says of the lines of its bots' memories; null from a Kinbot that doesn't. */
    const itsLines =
      lines && said?.memory && typeof said.memory === "object" ? (said.memory as Record<string, unknown>) : null;
    const { memory: ourLines, held, closed } = await memories();
    const itsClosed = new Set(Array.isArray(said?.closed) ? said.closed.map(String) : []);
    /** The two memories of a bot are put together, whichever file is newer, once for what each of them says now. */
    const joins = (rel: string, there: string, here: string) => {
      const slug = MEMORY_OF.exec(rel)?.[1];
      if (!slug || !itsLines || !ourLines[slug]) return null;
      const marks = readMarks(itsLines[slug], now());
      if (!marks) return null;
      const as = JSON.stringify([there, here, marks, ourLines[slug], itsClosed.has(slug), closed.includes(slug)]);
      return { marks, as, done: joinedAs.get(`${peer.url} ${slug}`) === as };
    };
    /** Both compare the instructions without what the bot remembers; an older Kinbot has them whole. */
    const bare = said?.bare === true;
    const theirs = new Set(Array.isArray(said?.apart) ? said.apart.filter((one) => typeof one === "string") : []);
    onApart(peer, [...theirs]);
    /** Kept by either of the two: not a word of it goes over. */
    const stays = (rel: string) => keptHere(rel) || theirs.has(memoryPathOf(rel) ?? "");
    const remoteList = (said?.files ?? []).filter((entry) => !stays(entry.path));
    const localList = (await manifest({ bare })).filter((entry) => !stays(entry.path));
    const localMap = new Map(localList.map((e) => [e.path, e]));
    const remoteMap = new Map(remoteList.map((e) => [e.path, e]));

    let pulled = 0;
    let pushed = 0;
    const appliedPaths: string[] = [];

    /** The instructions of a bot one of the two keeps, where the other has none. */
    const isFirst = (entry: SyncFileEntry) => memoryPathOf(entry.path) !== null && entry.path.endsWith("/AGENTS.md");
    const firstHere = (said?.offers ?? []).filter(
      (entry) =>
        isFirst(entry) &&
        isAllowedSyncPath(entry.path) &&
        theirs.has(memoryPathOf(entry.path)!) &&
        !keptHere(entry.path) &&
        !existsSync(resolveSyncTarget(botsRoot, vaultFile, entry.path)),
    );
    const firstThere = (await offers()).filter(
      (entry) =>
        !theirs.has(memoryPathOf(entry.path)!) && !(said?.files ?? []).some((there) => there.path === entry.path),
    );

    // Pull files where remote wins. The first instructions before the bot itself: once it is there, this computer writes some of its own.
    // A bot that isn't here yet comes after its files: seen without its memory, what it remembers would then come as lines nobody knows.
    const isNewHere = (rel: string) => !existsSync(resolveSyncTarget(botsRoot, vaultFile, rel));
    /** The bots whose memory didn't come through: a new one waits for the next sync with it. */
    const without = new Set<string>();
    const itsHeld = new Set(Array.isArray(said?.held) ? said.held.map(String) : []);
    for (const slug of itsHeld) without.add(slug);
    const waits = (rel: string, isNew: (rel: string) => boolean) => {
      const slug = BOT_FILE.exec(rel)?.[1];
      return slug !== undefined && without.has(slug) && isNew(rel);
    };
    const missed = (rel: string) => {
      const slug = MEMORY_OF.exec(rel)?.[1];
      if (slug) without.add(slug);
    };
    for (const remote of [...firstHere, ...botsLast(remoteList, isNewHere)]) {
      const first = firstHere.includes(remote);
      if (!isAllowedSyncPath(remote.path) || waits(remote.path, isNewHere)) continue;
      const slug = MEMORY_OF.exec(remote.path)?.[1];
      if (slug && held.includes(slug)) continue; // the one here is being looked at, or can't be told about
      const here = localMap.get(remote.path);
      const join = here ? joins(remote.path, remote.sha256, here.sha256) : null;
      if (join ? join.done : !first && !incomingWins(here, remote)) continue;
      const res = await fetcher(
        `${peer.url}/api/cluster/file?path=${encodeURIComponent(remote.path)}${bare ? "&bare=1" : ""}`,
        {
          redirect: "error",
          signal: AbortSignal.timeout(20_000),
          headers,
        },
      );
      const bytes = res.ok ? Buffer.from(await res.arrayBuffer()) : null;
      if (!bytes || createHash("sha256").update(bytes).digest("hex") !== remote.sha256) {
        missed(remote.path);
        continue;
      }
      const wrote = await applyIncomingFile(remote.path, bytes, remote.mtimeMs, remote.epoch, {
        first,
        marks: join?.marks ?? (slug && !here ? readMarks(itsLines?.[slug], now()) : null),
      });
      if (wrote) {
        pulled++;
        appliedPaths.push(remote.path);
      }
    }

    // Push files where local wins.
    without.clear();
    for (const slug of held) without.add(slug);
    const isNewThere = (rel: string) => !remoteMap.has(rel);
    for (const local of [...firstThere, ...botsLast(localList, isNewThere)]) {
      if (waits(local.path, isNewThere)) continue;
      const remote = remoteMap.get(local.path);
      const slug = MEMORY_OF.exec(local.path)?.[1];
      if (slug && itsHeld.has(slug)) continue; // it has one, which it is looking at
      const join = remote ? joins(local.path, remote.sha256, local.sha256) : null;
      if (remote && (join ? join.done : !incomingWins(remote, local))) continue;
      const data = await readSyncFile(local.path, { bare });
      if (!data || data.sha256 !== local.sha256) {
        missed(local.path);
        continue;
      }
      const res = await fetcher(`${peer.url}/api/cluster/file`, {
        method: "PUT",
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          path: local.path,
          mtimeMs: local.mtimeMs,
          epoch: local.epoch,
          ...(firstThere.includes(local) ? { first: true } : {}),
          ...(slug && ourLines[slug] ? { marks: ourLines[slug] } : {}),
          contentBase64: data.bytes.toString("base64"),
        }),
      });
      if (!res.ok) missed(local.path);
      else if (!join) pushed++;
      else {
        joinedAs.set(`${peer.url} ${slug}`, join.as);
        if (((await res.json().catch(() => null)) as { applied?: boolean } | null)?.applied) pushed++;
      }
    }

    peer.lastSyncedAt = new Date(now()).toISOString();
    peer.lastError = null;
    await saveConfig(cfg);
    if (appliedPaths.length) await onApplied?.(appliedPaths);
    return { pulled, pushed };
  }

  /** Sync with every registered peer node (best-effort; unreachable peers record lastError and move on). */
  async function syncAll(): Promise<Array<{ peer: string; pulled: number; pushed: number; error?: string }>> {
    const cfg = await loadConfig();
    const results: Array<{ peer: string; pulled: number; pushed: number; error?: string }> = [];
    for (const peer of cfg.peers) {
      try {
        const res = await syncWithPeer(peer);
        results.push({ peer: peer.url, ...res });
      } catch (error) {
        peer.lastError = (error as Error).message;
        await saveConfig(cfg).catch(() => {});
        results.push({ peer: peer.url, pulled: 0, pushed: 0, error: peer.lastError });
      }
    }
    return results;
  }

  // Batch local writes, including changes made while a peer sync is in flight.
  let syncTimer: NodeJS.Timeout | undefined;
  let syncingChanges = false;
  let changesPending = false;
  function scheduleSync() {
    changesPending = true;
    if (syncTimer || syncingChanges) return;
    syncTimer = setTimeout(async () => {
      syncTimer = undefined;
      changesPending = false;
      syncingChanges = true;
      try {
        await syncAll();
      } catch (error) {
        console.error("cluster sync", (error as Error).message);
      } finally {
        syncingChanges = false;
        if (changesPending) scheduleSync();
      }
    }, 2_000).unref();
  }

  async function status() {
    const cfg = await loadConfig();
    return {
      clusterId: cfg.clusterId,
      peers: cfg.peers,
      activeJoinCode:
        ticket && now() < ticket.expiresAt ? { expiresAt: new Date(ticket.expiresAt).toISOString() } : null,
    };
  }

  async function removePeer(urlOrId: string) {
    const cfg = await loadConfig();
    cfg.peers = cfg.peers.filter((p) => p.id !== urlOrId && p.url !== urlOrId);
    await saveConfig(cfg);
    return { peers: cfg.peers };
  }

  return {
    status,
    verifyBearer,
    createJoinCode,
    redeemJoinCode,
    joinPeer,
    manifest,
    apartHere,
    memories,
    offers,
    readSyncFile,
    applyIncomingFile,
    syncWithPeer,
    syncAll,
    scheduleSync,
    removePeer,
    stat: (rel: string) => stat(resolveSyncTarget(botsRoot, vaultFile, rel)),
  };
}

export type NodeSync = ReturnType<typeof createNodeSync>;
