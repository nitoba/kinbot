// The switch behind Settings → Permissions → "Isolate bots from Kinbot's secrets" (docs/design/ISOLATION.md).
// Turning it on writes the wrapper (isolation.mts) and points T3's `claudeAgent` provider instance at it with
// T3's own settings RPC, never by editing `~/.t3/userdata/settings.json`; turning it off puts the binary path back.
// While it is on, Kinbot's own API needs a signed-in session on every listener, loopback included (`requestAuthed`): a
// bot's MCP servers and hooks run outside Claude's sandbox and reach the loopback. So turning it on needs a password.
//   GET /api/isolation                 -> { supported, reason?, enabled, active, wrappers, error, passwordSet }
//   PUT /api/isolation { enabled }     -> the same, after the change; a failure answers it with `error` set (502), and
//                                         turning it on without a password is refused (409, code "needs-password")
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { installSessionGit } from "./bot-repos.mts";
import {
  type BwrapStatus,
  type IsolationPaths,
  installGuard,
  installRelay,
  installWrapper,
  isolationPlan,
  resolveClaude,
  WRAPPER_NAME,
  wrapperName,
} from "./isolation.mts";
import { renderPlatformWrapper, wrapperStatus } from "./isolation-macos.mts";
import { fixOf } from "./link-fix.mts";
import { claudeAccounts } from "./own-files.mts";
import { replaceFileSync } from "./safe-write.mts";

type Rpc = { call: (tag: string, payload: object, options?: { timeoutMs?: number }) => Promise<any> };
type Instance = Record<string, any>;

/** What the control keeps between runs, in `<kinbotHome>/bin`, which the wrapper makes read-only for a bot. */
type State = {
  enabled: boolean;
  /** Each claudeAgent instance's `binaryPath` before the wrapper, `null` when it had none. */
  previous: Record<string, string | null>;
  /** Each instance's wrapper, and the Claude it runs (the instance's own, so two instances can run two Claudes). */
  wrappers: Record<string, { wrapper: string; claude: string }>;
  error: string | null;
  /** (#161) The command that fixes `error`, when there is one: the page shows it with a Copy button. */
  fix?: string | null;
  /** (#178) The folders of the Claude accounts T3's instances run on, where T3 says so (`claudeFoldersOf`). */
  claudeFolders?: string[];
  /** (#67) When it went on, kept while it stays on: Settings › Isolation counts the days it has run (`since`). */
  since?: string | null;
};

export type IsolationStatus = {
  supported: boolean;
  reason?: string;
  enabled: boolean;
  /** Whether T3 launches the wrapper right now; `null` when T3 didn't answer. */
  active: boolean | null;
  wrappers: string[];
  error: string | null;
  fix: string | null;
};

const CLAUDE_DRIVER = "claudeAgent";
const DEFAULT_INSTANCE = "claudeAgent";
const CALL_TIMEOUT_MS = 15_000;

const stateFileOf = (kinbotHome: string) => path.join(kinbotHome, "bin", "isolation-state.json");

/**
 * The claudeAgent instances that launch the wrapper while the switch is on, else null. A bot can write a helper Bot's
 * `bot.json` with any model, and the project's default may be Codex, so the gateway starts every Bot on one of these.
 */
export function isolatedInstances(kinbotHome: string): string[] | null {
  try {
    const state = JSON.parse(readFileSync(stateFileOf(kinbotHome), "utf8"));
    if (state.enabled !== true) return null;
    const ids = Object.keys(state.previous ?? {});
    return ids.length ? ids : [DEFAULT_INSTANCE];
  } catch {
    return null;
  }
}

/** (#178) The Claude accounts' folders T3 names, as the state last held them. */
export function claudeFolders(kinbotHome: string): string[] {
  try {
    const { claudeFolders: held } = JSON.parse(readFileSync(stateFileOf(kinbotHome), "utf8"));
    return Array.isArray(held) ? held.filter((dir) => typeof dir === "string") : [];
  } catch {
    return [];
  }
}

/** `CLAUDE_CONFIG_DIR` as T3's instances set it: by their own field for it (`homePath`), or among their variables. */
export function claudeFoldersOf(instances: Record<string, Instance | undefined>, home: string): string[] {
  const told = Object.values(instances).flatMap((instance) => [
    instance?.config?.homePath,
    ...(Array.isArray(instance?.environment) ? instance.environment : [])
      .filter((variable: Instance) => variable?.name === "CLAUDE_CONFIG_DIR")
      .map((variable: Instance) => variable.value),
  ]);
  const dirs = told.flatMap((dir) => {
    if (typeof dir !== "string" || /[\r\n]/.test(dir)) return [];
    const full = dir.startsWith("~/") ? path.join(home, dir.slice(2)) : dir;
    return path.isAbsolute(full) ? [path.resolve(full)] : [];
  });
  return [...new Set(dirs)].toSorted();
}

/** `model` when it runs on an isolated instance (or isolation is off), else `fallback` on one that is. */
export function isolatedModel(model: unknown, instances: string[] | null | undefined, fallback: Instance): unknown {
  if (!instances) return model;
  const instanceId = (model as Instance | null)?.instanceId;
  if (typeof instanceId === "string" && instances.includes(instanceId)) return model;
  return { ...fallback, instanceId: instances.includes(fallback.instanceId) ? fallback.instanceId : instances[0] };
}

/** Whether the switch is on, read straight from the saved state: the gateway asks it each time it writes a bot's settings. */
export function isolationEnabled(kinbotHome: string): boolean {
  try {
    return JSON.parse(readFileSync(stateFileOf(kinbotHome), "utf8")).enabled === true;
  } catch {
    return false;
  }
}

export const NEEDS_PASSWORD =
  "Set a Kinbot password first, in Settings → Remote access → Password. While bots are isolated, Kinbot asks for it on this computer too, so a program a bot starts can't use Kinbot's API.";
export const PASSWORD_KEEPS_ISOLATION =
  "Turn off \"Isolate bots from Kinbot's secrets\" in Settings → Permissions before removing the password: while it's on, the password is what keeps bots out of Kinbot's API.";

/** What `authed` knows about one request. The checks that cost something are functions, asked only when needed. */
export type AuthFacts = {
  /** "Isolate bots from Kinbot's secrets" is on. */
  isolated: boolean;
  /** The request came in on the Tailscale listener. */
  tailnet: boolean;
  tailnetUser: () => boolean;
  /** Cloudflare Access is configured, and whether this request carries a valid Access token. */
  hasAccess: boolean;
  accessToken: () => Promise<boolean>;
  passwordSet: () => Promise<boolean>;
  /** The request carries a valid session cookie (one only the password, or the open setup, hands out). */
  session: () => boolean;
};

/**
 * Whether a request may use Kinbot's API. With isolation off this is Kinbot's rule as it was. With it on, a bot's
 * process on this computer must not get in: no open setup without a password, and on the Tailscale listener the
 * `Tailscale-User-Login` header (which any local process can send) needs a session beside it.
 */
export async function requestAuthed(facts: AuthFacts): Promise<boolean> {
  // Tailscale identity is the only way in on this port, and it counts nowhere else.
  if (facts.tailnet)
    return facts.tailnetUser() && (!facts.isolated || ((await facts.passwordSet()) && facts.session()));
  if (facts.hasAccess && (await facts.accessToken())) return true;
  if (await facts.passwordSet()) return facts.session();
  // No password: Cloudflare Access is the only way in. Without Access configured either, it's an open dev setup,
  // never while bots are isolated.
  return !facts.hasAccess && !facts.isolated;
}

const failure = (message: string) => Object.assign(new Error(message), { status: 502 });

export function withBinaryPath(existing: Instance | undefined, binaryPath: string | null): Instance {
  const instance: Instance = { ...existing, driver: existing?.driver ?? CLAUDE_DRIVER };
  // A value T3 hides can't be sent back: the write replaces the whole instance and would blank it.
  const hidden = (instance.environment ?? []).some(
    (variable: Instance) => variable?.valueRedacted === true || variable?.sensitive === true,
  );
  if (hidden)
    throw failure(
      "T3 keeps secret environment values for its Claude instance, so Kinbot can't rewrite it safely. Set the Binary path in T3 Code's settings by hand.",
    );
  const config: Instance = { ...(instance.config as Instance | undefined) };
  if (binaryPath === null) delete config.binaryPath;
  else config.binaryPath = binaryPath;
  if (Object.keys(config).length) instance.config = config;
  else delete instance.config;
  return instance;
}

/**
 * T3's answer, or a failure once `ms` passed. The client's own deadline isn't relied on: a call that never settles
 * would hold the switch's queue, and the password change waits in it.
 */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(failure("Kinbot's engine didn't answer in time.")), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The claudeAgent instances T3 has, by id, plus the default one when T3 has not written it out. */
export async function claudeInstances(
  client: Rpc,
  ms = CALL_TIMEOUT_MS,
): Promise<Record<string, Instance | undefined>> {
  const settings = await within(client.call("server.getSettings", {}, { timeoutMs: ms }), ms);
  const all: Record<string, Instance> = settings?.providerInstances ?? {};
  const found: Record<string, Instance | undefined> = {};
  for (const [id, instance] of Object.entries(all)) if (instance?.driver === CLAUDE_DRIVER) found[id] = instance;
  if (!Object.keys(found).length) found[DEFAULT_INSTANCE] = undefined;
  return found;
}

export const upsert = (client: Rpc, instanceId: string, instance: Instance, ms: number) =>
  within(
    client.call(
      "server.updateSettings",
      { patch: {}, providerInstanceMutation: { operation: "upsert", instanceId, instance } },
      { timeoutMs: ms },
    ),
    ms,
  );

/** What a wrapper of ours on disk runs, for one the saved state doesn't know (an instance copied in T3, a state file lost). */
function wrappedBy(wrapper: string): string | null {
  try {
    return /^CLAUDE='(.*)'$/m.exec(readFileSync(wrapper, "utf8"))?.[1]?.replaceAll("'\\''", "'") ?? null;
  } catch {
    return null;
  }
}

export function createIsolation({
  paths,
  rpc,
  platform = process.platform,
  checkBwrap = wrapperStatus,
  claudeSearchPath,
  onChange,
  check,
  beforeOn,
  callTimeoutMs = CALL_TIMEOUT_MS,
}: {
  paths: IsolationPaths;
  rpc: () => Promise<Rpc>;
  /** Throws why the switch can't go on (a link a bot could swap on the way to what the gateway trusts), before T3 is touched. */
  check?: () => void | Promise<void>;
  /**
   * Runs once T3 launches the wrapper, before the saved state says on: the gateway signs everyone out there. While the
   * switch was off a bot could read the session secret, and a gateway stopped right after the state went on would
   * otherwise come back on with that secret.
   */
  beforeOn?: () => Promise<void>;
  /** Runs after the switch went on or off: the gateway brings every bot's Claude settings in line with it. */
  onChange?: () => Promise<void>;
  platform?: NodeJS.Platform;
  checkBwrap?: (platform: NodeJS.Platform) => BwrapStatus;
  claudeSearchPath?: string;
  /** How long one call to T3 (the connection included) may take before the change fails. */
  callTimeoutMs?: number;
}) {
  const ms = callTimeoutMs;
  const connect = () => within(rpc(), ms);
  const binDir = path.join(paths.kinbotHome, "bin");
  const stateFile = stateFileOf(paths.kinbotHome);
  const blank: State = { enabled: false, previous: {}, wrappers: {}, error: null };

  const readState = (): State => {
    try {
      return { ...blank, ...JSON.parse(readFileSync(stateFile, "utf8")) };
    } catch {
      return { ...blank };
    }
  };
  const writeState = (state: State) => {
    mkdirSync(binDir, { recursive: true });
    replaceFileSync(stateFile, JSON.stringify(state, null, 2) + "\n", 0o600);
  };

  async function status(): Promise<IsolationStatus> {
    const supported = checkBwrap(platform);
    const state = readState();
    let active: boolean | null = false;
    if (state.enabled) {
      try {
        const found = await claudeInstances(await connect(), ms);
        active = Object.entries(found).every(
          ([id, instance]) => !!state.wrappers[id] && instance?.config?.binaryPath === state.wrappers[id].wrapper,
        );
      } catch {
        active = null;
      }
    }
    return {
      supported: supported.ok,
      ...(supported.ok ? {} : { reason: supported.reason }),
      enabled: state.enabled,
      active,
      wrappers: Object.values(state.wrappers).map(({ wrapper }) => wrapper),
      error: state.error,
      fix: state.error ? (state.fix ?? null) : null,
    };
  }

  const install = (bwrap: string, id: string, claude: string, folders: string[]) => {
    const plan = isolationPlan({ ...paths, claudeAccounts: claudeAccounts(paths.home, folders) });
    const name = wrapperName(id);
    const { runtime, t3ToolsInfo: info } = paths;
    const relay = runtime && info ? { runtime, script: installRelay(binDir), info, dir: binDir } : undefined;
    const gitFirst = platform === "linux" ? installSessionGit(binDir) : undefined;
    installWrapper({
      binDir,
      name,
      ...renderPlatformWrapper(platform, { bwrap, claude, plan, relay, gitFirst, name, binDir }),
    });
    return path.join(binDir, name);
  };

  async function enable(): Promise<IsolationStatus> {
    let state = readState();
    const bwrap = checkBwrap(platform);
    if (!bwrap.ok) return fail(state, bwrap.reason);
    try {
      await check?.();
    } catch (error) {
      return fail(state, error instanceof Error ? error.message : String(error), fixOf(error));
    }
    const done: string[] = [];
    const previous: Record<string, string | null> = {};
    let client: Rpc | undefined;
    try {
      client = await connect();
      const instances = await claudeInstances(client, ms);
      const wrappers: State["wrappers"] = {};
      const folders = claudeFoldersOf(instances, paths.home);
      for (const [id, instance] of Object.entries(instances)) {
        const current: string | null = instance?.config?.binaryPath || null;
        // Already one of ours: keep what the first run remembered, never wrap a wrapper.
        const ours =
          current !== null && path.dirname(current) === binDir && path.basename(current).startsWith(WRAPPER_NAME);
        previous[id] = !ours ? current : id in state.previous ? state.previous[id]! : wrappedBy(current!);
        const claude = resolveClaude({ configured: previous[id], searchPath: claudeSearchPath, home: paths.home });
        if (!claude)
          throw failure(
            "Claude Code was not found, so there is nothing to wrap. Install it or set its Binary path in T3 Code first.",
          );
        wrappers[id] = { wrapper: install(bwrap.bwrap, id, claude, folders), claude };
      }
      installGuard(binDir);
      // Before T3 loses them: a T3 that goes away halfway can't be put back, and its own paths would be nowhere.
      state = { ...state, previous, wrappers };
      writeState(state);
      for (const [id, instance] of Object.entries(instances)) {
        await upsert(client, id, withBinaryPath(instance, wrappers[id].wrapper), ms);
        done.push(id);
      }
      await beforeOn?.();
      writeState({
        enabled: true,
        previous,
        wrappers,
        claudeFolders: folders,
        error: null,
        since: state.enabled && state.since ? state.since : new Date().toISOString(),
      });
    } catch (error) {
      // Put back what was already pointed at the wrapper, so a half-done change never leaves T3 on a half-installed one.
      for (const id of done) {
        try {
          const current = (await claudeInstances(client!, ms))[id];
          await upsert(client!, id, withBinaryPath(current, previous[id] ?? null), ms);
        } catch {}
      }
      return fail(state, error instanceof Error ? error.message : String(error));
    }
    return settled();
  }

  async function disable(): Promise<IsolationStatus> {
    const state = readState();
    if (!state.enabled) return settled();
    try {
      const client = await connect();
      const instances = await claudeInstances(client, ms);
      for (const [id, instance] of Object.entries(instances)) {
        // Only an instance that still runs its wrapper goes back; one the user changed since is theirs.
        if (!state.wrappers[id] || instance?.config?.binaryPath !== state.wrappers[id].wrapper) continue;
        await upsert(client, id, withBinaryPath(instance, state.previous[id] ?? null), ms);
      }
      writeState({ ...state, enabled: false, error: null, since: null });
    } catch (error) {
      return fail(state, error instanceof Error ? error.message : String(error));
    }
    return settled();
  }

  /** At startup: keeps each wrapper in step with the plan and the Claude on this machine, without touching T3. */
  function refresh() {
    const state = readState();
    if (!state.enabled) return;
    const bwrap = checkBwrap(platform);
    if (!bwrap.ok) return;
    for (const [id, { claude: was }] of Object.entries(state.wrappers)) {
      const claude = resolveClaude({
        configured: state.previous[id] ?? (existsSync(was) ? was : null),
        searchPath: claudeSearchPath,
        home: paths.home,
      });
      if (claude) install(bwrap.bwrap, id, claude, state.claudeFolders ?? []);
    }
    installGuard(binDir);
  }

  /** (#178) Asks T3 which folders its Claude accounts use, and hides one that is new from the next sessions. Runs in `exclusive`. */
  async function learnFolders() {
    if (!readState().enabled) return;
    const folders = claudeFoldersOf(await claudeInstances(await connect(), ms), paths.home);
    const state = readState();
    if (!state.enabled || JSON.stringify(folders) === JSON.stringify(state.claudeFolders ?? [])) return;
    writeState({ ...state, claudeFolders: folders });
    refresh();
    await onChange?.();
  }

  /**
   * The Binary path a new Claude account must start with while the switch is on (its own wrapper, kept with the others), or null
   * while it is off. `folder` is hidden like any other account's. Runs in `exclusive`, before T3 has the account.
   */
  async function cover(id: string, folder: string): Promise<string | null> {
    const state = readState();
    if (!state.enabled) return null;
    const bwrap = checkBwrap(platform);
    if (!bwrap.ok) throw failure(bwrap.reason);
    const claude = resolveClaude({ configured: null, searchPath: claudeSearchPath, home: paths.home });
    if (!claude) throw failure("Claude Code was not found on this computer.");
    const folders = [...new Set([...(state.claudeFolders ?? []), folder])].toSorted();
    const wrapper = install(bwrap.bwrap, id, claude, folders);
    writeState({
      ...state,
      previous: { ...state.previous, [id]: null },
      wrappers: { ...state.wrappers, [id]: { wrapper, claude } },
      claudeFolders: folders,
    });
    refresh();
    await onChange?.();
    return wrapper;
  }

  /** An account `cover` was for is gone. Runs in `exclusive`; its folder stays hidden. */
  async function forget(id: string) {
    const state = readState();
    if (!(id in state.previous) && !(id in state.wrappers)) return;
    const { [id]: _, ...previous } = state.previous;
    const { [id]: __, ...wrappers } = state.wrappers;
    writeState({ ...state, previous, wrappers });
  }

  // One change at a time: an "off" sent while "on" is still running would read the old state and leave T3 on the wrapper.
  let queue: Promise<unknown> = Promise.resolve();
  // The gateway's password change runs in it too (`exclusive`), so the switch never goes on as the password goes away.
  const serial = <T,>(change: () => Promise<T>): Promise<T> => {
    const run = queue.then(change, change);
    queue = run.catch(() => {});
    return run;
  };

  /** After the switch moved: every bot's Claude settings follow it, and a failure there is the change's error. */
  async function settled(): Promise<IsolationStatus> {
    try {
      await onChange?.();
    } catch (error) {
      return fail(
        readState(),
        `The bots' Claude settings didn't follow: ${error instanceof Error ? error.message : error}`,
      );
    }
    return status();
  }

  async function fail(state: State, message: string, fix: string | null = null): Promise<IsolationStatus> {
    try {
      writeState({ ...state, error: message, fix });
    } catch {}
    return { ...(await status()), error: message, fix };
  }

  return {
    status,
    /** (#67) When the switch went on and has stayed on, `null` while it is off. */
    since: (): string | null => {
      const state = readState();
      return state.enabled ? (state.since ?? null) : null;
    },
    enable: () => serial(enable),
    /** Turns it on if `allowed`, asked in turn (after any change queued before) says so; `null` when it didn't. */
    enableIf: (allowed: () => Promise<boolean>) =>
      serial(async () => {
        // (#84) Where it can't run at all (macOS), that is the answer, before any password is asked for. Nothing is saved.
        const here = checkBwrap(platform);
        if (!here.ok) return { ...(await status()), error: here.reason };
        return (await allowed()) ? enable() : null;
      }),
    disable: () => serial(disable),
    refresh,
    learnFolders,
    cover,
    forget,
    exclusive: serial,
  };
}

export type Isolation = ReturnType<typeof createIsolation>;

export function createIsolationRoutes({
  isolation,
  send,
  readBody,
  requireJson,
  checkOrigin,
  passwordSet,
  unseenKeys = () => false,
  freshSession,
}: {
  isolation: Isolation;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string | string[]>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  passwordSet: () => Promise<boolean>;
  /** Whether there are access keys the owner wasn't shown (`seen`: the ids they were), which would go on working. */
  unseenKeys?: (seen: unknown) => boolean;
  /**
   * After an attempt to turn the switch on, which may have signed everyone out (`beforeOn`): this browser's new session
   * and device cookie, as its `set-cookie` header.
   */
  freshSession: (req: IncomingMessage) => Promise<Record<string, string | string[]>>;
}) {
  const noStore = { "cache-control": "no-store" };
  const state = async () => ({ ...(await isolation.status()), passwordSet: await passwordSet() });
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== "/api/isolation") return false;
      if (req.method === "GET") return (send(res, 200, await state(), noStore), true);
      if (req.method !== "PUT") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req);
      if (!body || typeof body !== "object" || typeof body.enabled !== "boolean") {
        return (send(res, 400, { error: "enabled must be true or false" }), true);
      }
      if (body.enabled && unseenKeys(body.keys) && !(await isolation.status()).enabled)
        return (
          send(
            res,
            409,
            { error: "There are access keys already. Confirm that they stay.", code: "keys-found" },
            noStore,
          ),
          true
        );
      // Asked in the switch's queue, so a password removed meanwhile is seen.
      const result = await (body.enabled ? isolation.enableIf(passwordSet) : isolation.disable());
      if (!result)
        return (send(res, 409, { ...(await state()), error: NEEDS_PASSWORD, code: "needs-password" }, noStore), true);
      // Turning it on may have signed everyone out even when a later step failed, so this browser gets its session back.
      const headers = { ...noStore, ...(body.enabled ? await freshSession(req) : {}) };
      return (send(res, result.error ? 502 : 200, { ...result, passwordSet: await passwordSet() }, headers), true);
    },
  };
}
