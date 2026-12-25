// Kinbot's own ai-memory (issue #112): the one process the gateway runs and watches for its bots' memory, and the
// one place that knows how to start it, who may read what in it and where its keys are. Nothing here is the owner's coding
// memory: the data folder is `KINBOT_HOME/memory/ai-memory` (hidden from bots while they are isolated, `isolationPlan`), the
// program is Kinbot's pinned copy (`memory-release.mts`) and the environment it gets is built from nothing.
//
// What it is held to, and what `memory-store.test.mts` proves against the real binary:
//   - loopback only, on a port picked at each start; every route but /healthz needs a token;
//   - no network use: no embeddings (so no model download), no LLM provider, the auto-improve scheduler off, no hooks;
//   - `new_projects_restricted`: a project nobody was granted is root's alone;
//   - one project per bot (`bot-<slug>`) and `shared`, never `_global`; one user and one `aim_` key per bot, with `read` on its
//     own project and on `shared` and nothing else. The bots never hold the key: the gateway pins who is asking.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs, lstatSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import type { MemorySearchStatus } from "../shared/memory.mts";
import { mayRun } from "./binaries.mts";
import { MemoryError, WORKSPACE, createMemoryClient } from "./memory-client.mts";
import {
  AI_MEMORY_VERSION,
  installAiMemory,
  installedBinary,
  platformOf,
  pruneOldReleases,
} from "./memory-release.mts";
import { replaceFile } from "./safe-write.mts";

/** The project of a bot's own memory, and the one every bot reads. */
export const botProject = (slug: string) => `bot-${slug}`;
export const SHARED_PROJECT = "shared";
export const botUser = (slug: string) => `bot-${slug}`;

const KEYS_FILE = "memory-keys.json";
/** How the gateway starts the program: nothing from its own environment reaches it (the owner's `AI_MEMORY_*` included). */
const CLEAN_PATH = "/usr/bin:/bin";

type BotKey = { user: string; credentialId: string; token: string; grants: string[] };
type KeyFile = {
  version: 1;
  /** Which store these keys belong to: a store made again (a new pepper) makes none of them work. */ store: string;
  bots: Record<string, BotKey>;
};

export type StoreDeps = {
  /** `KINBOT_HOME`. */
  home: string;
  /** The keys' folder: where the bots' keys are kept with the rest of the guarded state. */
  keysDir: string;
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  arch?: string;
  /** Called before every write in the keys' folder (`assertAppKeys`): a link planted there refuses it. */
  beforeKeysWrite?: () => void;
  /** Whether a program may run now: while bots are isolated, only one they can't change (`mayRun`). */
  mayRun?: (file: string) => boolean;
  /** Downloads and checks the pinned release; replaced by a test. */
  install?: typeof installAiMemory;
  log?: (line: string) => void;
  /** How long a start may take before it is stopped and tried again (a first start migrates the database). */
  startTimeoutMs?: number;
  /** The first wait before a stopped store is started again; it doubles up to 30 s. */
  retryBaseMs?: number;
  /** Notified each time the store becomes ready (first start and after a restart): the first import runs from here. */
  onReady?: () => void;
};

const sanitize = (text: string) => text.replace(/aim_[A-Za-z0-9_-]+/g, "aim_…").replace(/\b[0-9a-f]{64}\b/g, "…");

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function privateDir(dir: string) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${dir} must be a real folder`);
  if (process.getuid && stat.uid !== process.getuid()) throw new Error(`${dir} belongs to someone else`);
  await fs.chmod(dir, 0o700);
}

function isOurServer(pid: number, dataDir: string): boolean {
  try {
    if (process.platform === "linux") {
      const argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      return argv.some((arg) => path.basename(arg) === "ai-memory") && argv.includes("serve") && argv.includes(dataDir);
    }
    return false;
  } catch {
    return false;
  }
}

async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += await folderBytes(full);
    else if (entry.isFile()) total += (await fs.stat(full).catch(() => null))?.size ?? 0;
  }
  return total;
}

export function createMemoryStore(deps: StoreDeps) {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const log = deps.log ?? (() => {});
  const memoryDir = path.join(deps.home, "memory");
  const dataDir = path.join(memoryDir, "ai-memory");
  const homeDir = path.join(memoryDir, "home");
  const keyFile = path.join(deps.keysDir, KEYS_FILE);
  const allowed = deps.mayRun ?? mayRun;

  /**
   * Whether this gateway runs memory search at all: the background service (`KINBOT_SERVICE=1`, what `kinbot up` installs) does,
   * and so does a gateway told to (`KINBOT_MEMORY=on`, or a binary named with `KINBOT_MEMORY_BIN`); `KINBOT_MEMORY=off` never does.
   * A gateway started any other way (a test's, a terminal's `kinbot serve`) downloads nothing and starts nothing.
   */
  const offReason = (): string | null => {
    if (env.KINBOT_MEMORY === "off") return "Memory search is switched off.";
    if (env.KINBOT_MEMORY === "on" || env.KINBOT_MEMORY_BIN || env.KINBOT_SERVICE === "1") return null;
    return "Memory search runs with Kinbot's background service. Set KINBOT_MEMORY=on to run it from a terminal.";
  };
  // Known from the first moment, so nothing is offered to a bot before `start()` has run.
  const firstOff = offReason();
  let state: MemorySearchStatus = firstOff
    ? { state: "off", message: firstOff, version: AI_MEMORY_VERSION }
    : { state: "starting", message: "Memory search is starting.", version: AI_MEMORY_VERSION };
  let child: ChildProcess | null = null;
  let port = 0;
  let root = "";
  let storeId = "";
  let bin: string | null = null;
  let stopping = false;
  /** The store's own commands still running (`admin`): they write in its folder, so a stop ends them too. */
  const commands = new Set<ChildProcess>();
  /** Set by a stop until the next start: no command begins meanwhile. */
  let halted = false;
  let starting: Promise<void> | null = null;
  let restarts = 0;
  let sizeAt = 0;
  let sizeBytes = 0;
  let keys: KeyFile | null = null;
  let tail: string[] = [];

  const client = createMemoryClient({
    url: () => (port && state.state === "ready" ? `http://127.0.0.1:${port}` : null),
  });
  const set = (next: Partial<MemorySearchStatus> & Pick<MemorySearchStatus, "state" | "message">) => {
    state = { ...state, ...next, version: next.version ?? state.version ?? AI_MEMORY_VERSION };
  };

  // ---- the program ------------------------------------------------------------------------------------------------

  async function resolveBinary(): Promise<string | null> {
    const override = env.KINBOT_MEMORY_BIN?.trim();
    if (override) return path.isAbsolute(override) ? override : null;
    return installedBinary(deps.home);
  }

  async function admin(args: string[], timeoutMs = 20_000): Promise<string> {
    if (!bin) throw new MemoryError("The memory store isn't installed");
    if (halted) throw new MemoryError("The memory store was stopped");
    return new Promise((resolve, reject) => {
      const run = execFile(
        bin as string,
        [...args, "--data-dir", dataDir],
        { env: cleanEnv(), timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          commands.delete(run);
          if (error) {
            const said = sanitize(String(stderr || stdout || error.message))
              .trim()
              .split("\n")
              .filter((line) => !/\bINFO\b/.test(line))
              .slice(-3)
              .join(" ");
            return reject(new MemoryError(said.slice(0, 300) || "The memory store's command failed"));
          }
          resolve(stdout);
        },
      );
      commands.add(run);
      run.stdin?.on("error", () => {});
      run.stdin?.end(); // a command that asks "are you sure?" would wait on it for ever
    });
  }

  function cleanEnv(): NodeJS.ProcessEnv {
    return {
      PATH: CLEAN_PATH,
      HOME: homeDir,
      XDG_CONFIG_HOME: path.join(homeDir, ".config"),
      XDG_DATA_HOME: path.join(homeDir, ".local", "share"),
      TMPDIR: path.join(homeDir, "tmp"),
      LANG: "C.UTF-8",
      AI_MEMORY_DATA_DIR: dataDir,
      AI_MEMORY_SERVER_URL: `http://127.0.0.1:${port}`,
      AI_MEMORY_EMBEDDING_PROVIDER: "none",
    };
  }

  // ---- start and stop ---------------------------------------------------------------------------------------------

  async function writeConfig(pepper: string) {
    const config = [
      "# Written by Kinbot at every start; edits are lost. Kinbot's own memory store, not the owner's coding memory.",
      'language = "en"',
      `bind = "127.0.0.1:${port}"`,
      'embedding_provider = "none"',
      'allowed_hosts = ["localhost", "127.0.0.1", "::1"]',
      'log_level = "warn"',
      "",
      "[auth]",
      `token_pepper = "${pepper}"`,
      'bearer_token_file = "auth-tokens/default"',
      "new_projects_restricted = true",
      "",
      "[auto_improve.scheduler]",
      "enabled = false",
      "",
    ].join("\n");
    await replaceFile(path.join(dataDir, "config.toml"), config, 0o600);
  }

  async function ensureInitialised(): Promise<string> {
    const configFile = path.join(dataDir, "config.toml");
    const tokenFile = path.join(dataDir, "auth-tokens", "default");
    const pepperOf = async () =>
      /^token_pepper\s*=\s*"([0-9a-f]+)"/m.exec(await fs.readFile(configFile, "utf8").catch(() => ""))?.[1] ?? "";
    let pepper = await pepperOf();
    const haveToken = await fs.stat(tokenFile).then(
      (s) => s.isFile(),
      () => false,
    );
    if (!pepper || !haveToken) {
      // `init` writes the pepper and the root token. It's run as often as needed: a half-made folder is made again.
      await fs.rm(configFile, { force: true });
      await admin(["init", "--force"]);
      pepper = await pepperOf();
      if (!pepper) throw new Error("The memory store didn't make its key pepper");
    }
    return pepper;
  }

  async function stopStale() {
    // A server a killed gateway left behind holds the data folder's lock: it is ours only if its arguments say so.
    const holder = Number.parseInt(
      /(\d+)/.exec(await fs.readFile(path.join(dataDir, ".serve.lock.holder"), "utf8").catch(() => ""))?.[1] ?? "",
      10,
    ); // the file says `pid=<n>`
    if (!Number.isInteger(holder) || holder <= 1 || holder === process.pid || !isOurServer(holder, dataDir)) return;
    log(`memory: stopping a memory store left running (pid ${holder})`);
    process.kill(holder, "SIGTERM");
    for (let i = 0; i < 50 && isOurServer(holder, dataDir); i += 1) await new Promise((r) => setTimeout(r, 100));
    if (isOurServer(holder, dataDir)) process.kill(holder, "SIGKILL");
  }

  async function launch() {
    bin = await resolveBinary();
    if (!bin) {
      if (env.KINBOT_MEMORY_INSTALL === "off") {
        set({
          state: "not-installed",
          message: "Memory search isn't installed. Your bots keep reading their memory files.",
        });
        return;
      }
      set({ state: "installing", message: "Memory search is being installed." });
      try {
        const install = deps.install ?? installAiMemory;
        await install(deps.home, { log, platform: deps.platform, arch: deps.arch });
        bin = await resolveBinary();
        await pruneOldReleases(deps.home).catch(() => {});
      } catch (error) {
        log(`memory: install failed: ${(error as Error).message}`);
        set({
          state: "not-installed",
          message:
            "Memory search couldn't be installed (offline, or the download didn't check out). Your bots keep reading their memory files.",
        });
        return;
      }
      if (!bin) {
        set({
          state: "not-installed",
          message: "Memory search isn't installed. Your bots keep reading their memory files.",
        });
        return;
      }
    }
    if (!allowed(bin)) {
      set({ state: "failed", message: "Memory search is held back: its program sits where a bot could change it." });
      return;
    }
    set({ state: "starting", message: "Memory search is starting." });
    await privateDir(memoryDir);
    await Promise.all([dataDir, homeDir, path.join(homeDir, "tmp")].map(privateDir));
    port = await freePort();
    const pepper = await ensureInitialised();
    storeId = createHash("sha256").update(pepper).digest("hex").slice(0, 16);
    await writeConfig(pepper);
    await stopStale();
    root = (await fs.readFile(path.join(dataDir, "auth-tokens", "default"), "utf8")).trim();
    keys = null;

    tail = [];
    stopping = false;
    const proc = spawn(
      bin,
      [
        "serve",
        "--transport",
        "http",
        "--enable-api",
        "--data-dir",
        dataDir,
        "--bind",
        `127.0.0.1:${port}`,
        "--language",
        "en",
      ],
      {
        env: cleanEnv(),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    child = proc;
    const keep = (chunk: Buffer) => {
      tail = [...tail, ...sanitize(String(chunk)).split("\n").filter(Boolean)].slice(-30);
    };
    proc.stdout?.on("data", keep);
    proc.stderr?.on("data", keep);
    // A gateway that exits takes its store with it; one killed outright leaves it for the next start (`stopStale`).
    const withParent = () => {
      try {
        proc.kill("SIGTERM");
      } catch {
        // already gone
      }
    };
    process.once("exit", withParent);
    proc.on("exit", (code, signal) => {
      process.off("exit", withParent);
      onExit(proc, code, signal);
    });
    proc.on("error", (error) => log(`memory: couldn't start: ${error.message}`));

    // The store answers /healthz when it can serve; its first start also migrates its database.
    const limit = deps.startTimeoutMs ?? 30_000;
    const until = Date.now() + limit;
    for (;;) {
      if (child !== proc) return;
      if (await createMemoryClient({ url: () => `http://127.0.0.1:${port}` }).healthy()) break;
      if (Date.now() > until) {
        set({ state: "failed", message: "Memory search didn't start. Your bots keep reading their memory files." });
        log(`memory: didn't answer in ${Math.round(limit / 1000)} s. Last lines: ${tail.slice(-3).join(" | ")}`);
        // A start that hangs is stopped, and the exit handler tries again: left running it would be "failed" for ever.
        try {
          proc.kill("SIGKILL");
        } catch {
          // already gone
        }
        return;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    restarts = 0;
    deadAt = 0;
    set({ state: "ready", message: "Memory search is running.", version: AI_MEMORY_VERSION });
    log(`memory: ai-memory ${AI_MEMORY_VERSION} ready on 127.0.0.1:${port}`);
    deps.onReady?.();
  }

  function onExit(proc: ChildProcess, code: number | null, signal: NodeJS.Signals | null) {
    if (child !== proc) return;
    child = null;
    if (stopping) return;
    log(`memory: the store stopped (${signal ?? code}). Last lines: ${tail.slice(-2).join(" | ")}`);
    set({ state: "failed", message: "Memory search stopped. Your bots keep reading their memory files." });
    if (restarts >= 5) return;
    restarts += 1;
    const wait = Math.min(30_000, (deps.retryBaseMs ?? 1_000) * 2 ** restarts);
    setTimeout(() => void start(), wait).unref();
  }

  /** Starts the store. Never throws: a store that can't run is a status, and the bots keep their files. */
  function start(): Promise<void> {
    if (starting) return starting;
    starting = (async () => {
      try {
        const off = offReason();
        if (off) {
          set({ state: "off", message: off });
          return;
        }
        if (!platformOf(platform, deps.arch ?? process.arch) && !env.KINBOT_MEMORY_BIN) {
          set({
            state: "off",
            message: "Memory search isn't available on this system yet. Your bots keep reading their memory files.",
          });
          return;
        }
        if (child) return;
        halted = false;
        await launch();
      } catch (error) {
        log(`memory: ${sanitize((error as Error).message)}`);
        set({ state: "failed", message: "Memory search couldn't start. Your bots keep reading their memory files." });
      } finally {
        starting = null;
      }
    })();
    return starting;
  }

  async function stop() {
    stopping = halted = true;
    await Promise.all(
      [...commands].map(
        (command) =>
          new Promise<void>((resolve) => {
            if (command.exitCode !== null || command.signalCode !== null) return resolve();
            command.once("error", () => resolve()).once("exit", () => resolve());
            command.kill("SIGKILL");
          }),
      ),
    );
    const proc = child;
    child = null;
    if (!proc || proc.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => (proc.kill("SIGKILL"), resolve()), 4_000);
      proc.once("exit", () => (clearTimeout(timer), resolve()));
      proc.kill("SIGTERM");
    });
  }

  // ---- keys -------------------------------------------------------------------------------------------------------

  async function readKeys(): Promise<KeyFile> {
    if (keys && keys.store === storeId) return keys;
    let parsed: KeyFile | null = null;
    try {
      const text = await fs.readFile(keyFile, "utf8");
      const candidate = JSON.parse(text) as KeyFile;
      if (
        candidate?.version === 1 &&
        candidate.store === storeId &&
        candidate.bots &&
        typeof candidate.bots === "object"
      )
        parsed = candidate;
    } catch {
      // Not there, or damaged: a store made again has no keys that work, so none are kept.
    }
    keys = parsed ?? { version: 1, store: storeId, bots: {} };
    return keys;
  }

  async function saveKeys(next: KeyFile) {
    deps.beforeKeysWrite?.();
    await replaceFile(keyFile, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    keys = next;
  }

  /** Serialised: two bots' keys are never made at once, so neither write loses the other. */
  let keyQueue: Promise<unknown> = Promise.resolve();
  const inKeyQueue = <T,>(work: () => Promise<T>): Promise<T> => {
    const run = keyQueue.then(work, work);
    keyQueue = run.catch(() => {});
    return run;
  };

  /**
   * Makes the bot's user and key. Grants wait for its project to exist (`grantBot`). A bot with no key yet has no project of
   * its own: one by this name is somebody else's (a key can create any project, and its creator keeps access to it), so it is
   * purged first and `claim` (the first copy, as root) runs at once, so the project is root's from its first page.
   */
  function provisionBot(slug: string, claim?: () => Promise<void>): Promise<void> {
    return inKeyQueue(async () => {
      const file = await readKeys();
      if (file.bots[slug]) return;
      // With any human user the store refuses to start again unless a root human exists (a restart would fail): this one is
      // made first, its random password is never kept, and nobody signs in (no web surface is served).
      try {
        await admin(["user", "add-human", "--username", "kinbot", "--role", "root", "--json"]);
      } catch (error) {
        if (!/already taken/i.test((error as Error).message)) throw error;
      }
      const user = botUser(slug);
      try {
        await admin(["user", "add-human", "--username", user, "--json"]);
      } catch (error) {
        if (!/already taken/i.test((error as Error).message)) throw error;
      }
      await admin(["user", "disable", user, "--yes"]).catch(() => {}); // a bot never signs in: only its key works
      const made = JSON.parse(await admin(["api-key", "add", "--username", user, "--label", "kinbot", "--json"]));
      const token = String(made?.token ?? "");
      const credentialId = String(made?.credential?.id ?? "");
      if (!token.startsWith("aim_") || !credentialId) throw new MemoryError("The memory store didn't make a key");
      await admin(["purge-project", "--workspace", WORKSPACE, "--project", botProject(slug), "--confirm"]).catch(
        () => {},
      ); // none is fine
      await claim?.();
      await saveKeys({ ...file, bots: { ...file.bots, [slug]: { user, credentialId, token, grants: [] } } });
    });
  }

  /** Gives the bot's user `read` on its own project and on `shared`, once each project exists. */
  function grantBot(slug: string, projects: string[]): Promise<void> {
    return inKeyQueue(async () => {
      const file = await readKeys();
      const entry = file.bots[slug];
      if (!entry) return;
      const missing = projects.filter((project) => !entry.grants.includes(project));
      for (const project of missing) {
        await admin([
          "user",
          "grant",
          "--user",
          entry.user,
          "--workspace",
          WORKSPACE,
          "--project",
          project,
          "--level",
          "read",
        ]);
        entry.grants.push(project);
      }
      if (missing.length) await saveKeys({ ...file, bots: { ...file.bots, [slug]: entry } });
    });
  }

  /** The bot's key, or null while it has none (or no grant on its own project yet). */
  async function tokenFor(slug: string): Promise<string | null> {
    const entry = (await readKeys()).bots[slug];
    return entry && entry.grants.includes(botProject(slug)) && entry.grants.includes(SHARED_PROJECT)
      ? entry.token
      : null;
  }

  /** A deleted or released bot: its key stops working, its project is deleted. Its Markdown files are not touched. */
  function forgetBot(slug: string): Promise<void> {
    return inKeyQueue(async () => {
      if (state.state !== "ready") return;
      const file = await readKeys();
      const entry = file.bots[slug];
      if (entry)
        await admin(["api-key", "revoke", entry.credentialId, "--yes"]).catch((error) =>
          log(`memory: couldn't revoke ${slug}'s key: ${error.message}`),
        );
      await admin(["purge-project", "--workspace", WORKSPACE, "--project", botProject(slug), "--confirm"]).catch(
        () => {},
      ); // none yet is fine
      if (entry) {
        const { [slug]: _gone, ...rest } = file.bots;
        await saveKeys({ ...file, bots: rest });
      }
    });
  }

  /**
   * The bots that exist are `live`. A key of any other bot is revoked and its project purged, and so is any `bot-<slug>` project
   * of a slug that isn't live (a bot deleted while the store was down, or during a copy that put its pages back). Never
   * `shared`, and never a project of a live bot. The Markdown files are not touched.
   */
  function reconcile(live: ReadonlySet<string>): Promise<{ revoked: string[]; purged: string[] }> {
    return inKeyQueue(async () => {
      const done = { revoked: [] as string[], purged: [] as string[] };
      if (state.state !== "ready") return done;
      let file = await readKeys();
      for (const [slug, entry] of Object.entries(file.bots)) {
        if (live.has(slug)) continue;
        await admin(["api-key", "revoke", entry.credentialId, "--yes"]).catch((error) =>
          log(`memory: couldn't revoke ${slug}'s key: ${error.message}`),
        );
        const { [slug]: _gone, ...rest } = file.bots;
        file = { ...file, bots: rest };
        await saveKeys(file);
        done.revoked.push(slug);
      }
      const liveProjects = new Set([SHARED_PROJECT, ...[...live].map(botProject)]);
      for (const entry of await client.listProjects(root).catch(() => [])) {
        if (entry.workspace !== WORKSPACE || !entry.project.startsWith("bot-") || liveProjects.has(entry.project))
          continue;
        await admin(["purge-project", "--workspace", WORKSPACE, "--project", entry.project, "--confirm"]).then(
          () => done.purged.push(entry.project),
          (error) => log(`memory: couldn't purge ${entry.project}: ${error.message}`),
        );
      }
      return done;
    });
  }

  // ---- numbers for Health -----------------------------------------------------------------------------------------

  function residentBytes(): number | undefined {
    const pid = child?.pid;
    if (!pid) return undefined;
    try {
      if (platform === "linux") {
        const kb = /VmRSS:\s+(\d+)\s+kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1];
        return kb ? Number(kb) * 1024 : undefined;
      }
    } catch {
      return undefined;
    }
    return undefined;
  }

  /**
   * Whether the store answers right now (`/healthz`, one second). An answer of "no" is kept for 2 s so a hung store is paid
   * for once, not by every call; a "yes" is never kept, so a store that hangs between two calls isn't waited on either.
   */
  let deadAt = 0;
  async function alive(): Promise<boolean> {
    if (state.state !== "ready") return false;
    if (Date.now() - deadAt < 2_000) return false;
    if (await client.healthy(1_000)) return true;
    deadAt = Date.now();
    return false;
  }

  async function status(): Promise<MemorySearchStatus> {
    if (state.state !== "ready") return state;
    if (!(await alive()))
      return {
        ...state,
        state: "failed",
        message: "Memory search isn't answering. Your bots keep reading their memory files.",
      };
    if (Date.now() - sizeAt > 20_000) {
      sizeBytes = await folderBytes(dataDir);
      sizeAt = Date.now();
    }
    let pages: number | undefined;
    try {
      pages = Number((await client.status(root))?.counts?.pages_latest);
      if (!Number.isFinite(pages)) pages = undefined;
    } catch {
      pages = undefined;
    }
    return { ...state, bytes: sizeBytes, pages, rss: residentBytes() };
  }

  return {
    start,
    stop,
    /** Marks the first import done or not, for Health. */
    note(next: Partial<MemorySearchStatus>) {
      state = { ...state, ...next };
    },
    status,
    client,
    /** The root token. Only the gateway's own sync and provisioning use it; it never leaves this process. */
    rootToken: () => (state.state === "ready" ? root : null),
    ready: () => state.state === "ready",
    /**
     * Whether memory search is part of this machine: false when it is switched off or its program isn't there, so the bots'
     * tools aren't offered (a session lists its tools once, and a tool that can only answer "unavailable" is noise). While it
     * starts, installs or has stopped for a while, they are: it comes back.
     */
    enabled: () => state.state !== "off" && state.state !== "not-installed",
    provisionBot,
    reconcile,
    alive,
    grantBot,
    tokenFor,
    forgetBot,
    paths: { memoryDir, dataDir, homeDir, keyFile },
    /** The store's process id while it runs (a test reads its sockets and environment). */
    pid: () => child?.pid ?? null,
    /** The last lines the store printed, with tokens removed. For a failure's detail. */
    tail: () => tail.slice(),
  };
}

export type MemoryStore = ReturnType<typeof createMemoryStore>;

/** Whether `dir` is a plain folder that may hold the store (used by a test and the wire). */
export function isPlainDir(dir: string): boolean {
  try {
    const stat = lstatSync(dir);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}
