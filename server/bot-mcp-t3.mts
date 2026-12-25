// A Bot's own tool servers (`bot`, and `executor` when it is configured), registered in T3 Code's settings
// instead of written to dotfiles in the Bot's folder. T3 Code with MCP server settings (late 2026) keeps them
// in `projectSettingsOverrides[projectId].mcpServers`, moves the `Authorization` header to its secret store
// (`sensitive: true`), and hands them to every provider's sessions in that project. That works the same for a
// Bot on another machine, where the gateway can't write files at all.
//
// Older T3 Code has no `mcpServers` setting: `syncBotMcpViaT3` then answers `{ managedByT3: false }` and the
// caller keeps writing `.mcp.json` / `.codex/config.toml` as before.
import { createHash } from "node:crypto";
import { withSettingsLock } from "./t3-settings-lock.mts";

/** The part of the environment pool this needs (EnvironmentPool satisfies it). */
export type SettingsPool = {
  call: <T = unknown>(
    environmentId: string | null | undefined,
    tag: string,
    payload?: object,
    timeoutMs?: number,
  ) => Promise<T>;
};

/** An HTTP MCP server as the gateway writes it into `.mcp.json` (see executorMcpDefinition). */
export type HttpMcpDefinition = { type?: string; url: string; headers?: Record<string, string> };

/** The names the Bot's own servers use; the user's other project servers are never touched. */
export const BOT_SERVER = "bot";
export const EXECUTOR_SERVER = "executor";

/** Headers whose value is a credential and so goes to T3's secret store. */
const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|api-key)$|token|secret|key/i;
const PROJECT_ID = /^[\w:.-]{1,256}$/;

type T3Variable = { name: string; value: string; sensitive?: boolean; valueRedacted?: boolean };
type T3Entry = {
  enabled?: boolean;
  transport?: { type: string; url?: string; headers?: T3Variable[]; [key: string]: unknown };
};

const failure = (message: string, status = 400) => Object.assign(new Error(message), { status });
const isRecord = (value: unknown): value is Record<string, any> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const own = (record: unknown, key: string): any =>
  isRecord(record) && Object.hasOwn(record, key) ? record[key] : undefined;

/** Whether this T3 Code's settings carry MCP servers (T3 Code before late 2026 doesn't). */
export function supportsMcpSettings(settings: unknown): boolean {
  return isRecord(settings) && isRecord(settings.mcpServers);
}

/** The T3 settings entry for one HTTP server, with every credential header marked sensitive. */
export function t3HttpEntry(definition: HttpMcpDefinition): T3Entry {
  const headers = Object.entries(definition.headers ?? {}).map(([name, value]) => ({
    name,
    value: String(value),
    sensitive: SECRET_HEADER.test(name),
  }));
  return { enabled: true, transport: { type: "http", url: definition.url, headers } };
}

/**
 * A digest of what would be registered, secrets included, so a caller can skip a write that changes nothing.
 * T3 never gives a stored secret back, so reading its settings can't tell whether a token rotated.
 */
export function botMcpFingerprint(servers: Record<string, HttpMcpDefinition | null>): string {
  const sorted = Object.keys(servers)
    .sort()
    .map((name) => [
      name,
      servers[name]
        ? {
            url: servers[name]!.url,
            headers: Object.entries(servers[name]!.headers ?? {}).sort(([a], [b]) => a.localeCompare(b)),
          }
        : null,
    ]);
  return createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
}

export type SyncBotMcpResult = { managedByT3: false } | { managedByT3: true; changed: boolean; fingerprint: string };

async function readSettings(pool: SettingsPool, environmentId: string | null | undefined, timeoutMs: number) {
  return readSettingsOrThrow(pool, environmentId, timeoutMs).catch(() => null);
}
/** T3 Code's settings; null when it answered without any. Rejects when it answered neither call (down, slow, offline). */
async function readSettingsOrThrow(pool: SettingsPool, environmentId: string | null | undefined, timeoutMs: number) {
  let answered = false;
  const settings = await pool.call<any>(environmentId, "server.getSettings", {}, timeoutMs).then(
    (value) => ((answered = true), value),
    () => null,
  );
  if (settings) return settings;
  // Some T3 Code answers settings only inside its config.
  const config = await pool.call<any>(environmentId, "server.getConfig", {}, timeoutMs).then(
    (value) => ((answered = true), value),
    () => null,
  );
  if (!answered) throw failure("T3 Code didn't answer, so the new bot's MCP servers aren't switched off yet.", 502);
  return config?.settings ?? null;
}

/**
 * Registers the Bot's `bot` server (and `executor`, or removes a stale one when it isn't configured) in its
 * T3 project's settings on `environmentId`. Returns `{ managedByT3: false }` when that T3 Code can't hold MCP
 * servers, or can't be read: the caller then writes the legacy dotfiles.
 *
 * `previousFingerprint`: the fingerprint a previous sync returned. When it matches, and T3 still has both
 * entries, nothing is written.
 */
export async function syncBotMcpViaT3({
  pool,
  environmentId,
  projectId,
  botMcpUrl,
  botToken,
  executor,
  previousFingerprint,
  timeoutMs = 15_000,
}: {
  pool: SettingsPool;
  environmentId: string | null | undefined;
  projectId: string;
  botMcpUrl: string;
  botToken: string;
  /** The Executor server definition, or null/undefined when Executor isn't configured (any old one is removed). */
  executor?: HttpMcpDefinition | null;
  previousFingerprint?: string | null;
  timeoutMs?: number;
}): Promise<SyncBotMcpResult> {
  if (!PROJECT_ID.test(projectId)) throw failure("Invalid project.");
  if (!/^https?:\/\//i.test(botMcpUrl)) throw failure("The Bot tools URL must start with http:// or https://.");
  if (!botToken) throw failure("The Bot needs a token for its tools.");
  // Read and write under the machine's settings lock, or a user's save to this project in between is lost (#320).
  return withSettingsLock<SyncBotMcpResult>(environmentId, async () => {
    const settings = await readSettings(pool, environmentId, timeoutMs);
    if (!supportsMcpSettings(settings)) return { managedByT3: false };

    const desired: Record<string, HttpMcpDefinition | null> = {
      [BOT_SERVER]: { type: "http", url: botMcpUrl, headers: { Authorization: `Bearer ${botToken}` } },
      [EXECUTOR_SERVER]: executor ?? null,
    };
    const fingerprint = botMcpFingerprint(desired);
    const current = own(settings.projectSettingsOverrides, projectId) ?? {};
    const servers: Record<string, T3Entry> = { ...(isRecord(current.mcpServers) ? current.mcpServers : {}) };

    const registered = (name: string) => {
      const entry = servers[name];
      return Boolean(entry && entry.transport?.type === "http" && entry.transport.url === desired[name]?.url);
    };
    const upToDate =
      previousFingerprint === fingerprint &&
      registered(BOT_SERVER) &&
      (desired[EXECUTOR_SERVER] ? registered(EXECUTOR_SERVER) : !(EXECUTOR_SERVER in servers));
    if (upToDate) return { managedByT3: true, changed: false, fingerprint };

    for (const [name, definition] of Object.entries(desired)) {
      if (definition) servers[name] = t3HttpEntry(definition);
      else delete servers[name];
    }
    // T3 replaces a project's whole entry, so the rest of it goes back as read (redacted secrets stay stored).
    try {
      await pool.call(
        environmentId,
        "server.updateSettings",
        { patch: { projectSettingsOverrides: { [projectId]: { ...current, mcpServers: servers } } } },
        timeoutMs,
      );
    } catch {
      // Never echo T3's message: it could repeat the token the request carried.
      throw failure("Kinbot's engine didn't save the Bot's tools.", 502);
    }
    return { managedByT3: true, changed: true, fingerprint };
  });
}

/**
 * Takes the Bot's own servers out of its T3 project's settings (when the Bot is deleted or turned back into a
 * plain project). Returns false when that T3 Code has no MCP settings, so there was nothing to remove there.
 */
export async function clearBotMcpViaT3({
  pool,
  environmentId,
  projectId,
  timeoutMs = 15_000,
}: {
  pool: SettingsPool;
  environmentId: string | null | undefined;
  projectId: string;
  timeoutMs?: number;
}): Promise<boolean> {
  if (!PROJECT_ID.test(projectId)) throw failure("Invalid project.");
  return withSettingsLock(environmentId, async () => {
    const settings = await readSettings(pool, environmentId, timeoutMs);
    if (!supportsMcpSettings(settings)) return false;
    const current = own(settings.projectSettingsOverrides, projectId);
    if (!isRecord(current) || !isRecord(current.mcpServers)) return true;
    if (!(BOT_SERVER in current.mcpServers) && !(EXECUTOR_SERVER in current.mcpServers)) return true;
    const servers = { ...current.mcpServers };
    delete servers[BOT_SERVER];
    delete servers[EXECUTOR_SERVER];
    try {
      await pool.call(
        environmentId,
        "server.updateSettings",
        { patch: { projectSettingsOverrides: { [projectId]: { ...current, mcpServers: servers } } } },
        timeoutMs,
      );
    } catch {
      throw failure("Kinbot's engine didn't remove the Bot's tools.", 502);
    }
    return true;
  });
}

/**
 * (#306) A new bot starts with none of the owner's MCP servers: in its T3 project every server of this machine's settings is
 * switched off (`{ enabled: false }`, T3's per-project switch), except the bot's own and any the project already has a setting
 * for. The owner turns them on per bot (Settings › Connectors). Returns false when that T3 Code answered without MCP settings: it
 * has no servers to give either. Rejects when T3 Code didn't answer (down, slow, the machine offline): nothing is known to be off.
 */
export async function switchOffMcpServers({
  pool,
  environmentId,
  projectId,
  timeoutMs = 15_000,
}: {
  pool: SettingsPool;
  environmentId: string | null | undefined;
  projectId: string;
  timeoutMs?: number;
}): Promise<boolean> {
  if (!PROJECT_ID.test(projectId)) throw failure("Invalid project.");
  return withSettingsLock(environmentId, async () => {
    const settings = await readSettingsOrThrow(pool, environmentId, timeoutMs);
    if (!supportsMcpSettings(settings)) return false;
    const current = own(settings.projectSettingsOverrides, projectId) ?? {};
    const servers: Record<string, T3Entry> = { ...(isRecord(current.mcpServers) ? current.mcpServers : {}) };
    const off = Object.keys(settings.mcpServers).filter(
      (name) => name !== BOT_SERVER && name !== EXECUTOR_SERVER && !Object.hasOwn(servers, name),
    );
    if (off.length === 0) return true;
    for (const name of off) servers[name] = { enabled: false };
    try {
      await pool.call(
        environmentId,
        "server.updateSettings",
        { patch: { projectSettingsOverrides: { [projectId]: { ...current, mcpServers: servers } } } },
        timeoutMs,
      );
    } catch {
      throw failure("T3 Code didn't switch the new bot's MCP servers off.", 502);
    }
    return true;
  });
}

/**
 * (#306) A bot's project has no MCP server of another organization on: each one `allowed` leaves out is switched off in the
 * project (`{ enabled: false }`), whether it is on for everyone now or not. The bot's
 * own server and Executor's are the gateway's, never touched. Returns how many it switched off; false when that T3 Code has
 * no MCP settings. Rejects when Kinbot's engine didn't answer.
 */
export async function holdMcpServersToOrg({
  pool,
  environmentId,
  projectId,
  allowed,
  timeoutMs = 15_000,
}: {
  pool: SettingsPool;
  environmentId: string | null | undefined;
  projectId: string;
  /** The servers the bot's organization may use, of the ones there are; null: no limit. */
  allowed: (names: string[]) => ReadonlySet<string> | null;
  timeoutMs?: number;
}): Promise<number | false> {
  if (!PROJECT_ID.test(projectId)) throw failure("Invalid project.");
  return withSettingsLock(environmentId, async () => {
    const settings = await readSettingsOrThrow(pool, environmentId, timeoutMs);
    if (!supportsMcpSettings(settings)) return false;
    const names = Object.keys(settings.mcpServers).filter((name) => name !== BOT_SERVER && name !== EXECUTOR_SERVER);
    const limit = allowed(names);
    if (!limit) return 0;
    const current = own(settings.projectSettingsOverrides, projectId) ?? {};
    const servers: Record<string, T3Entry> = { ...(isRecord(current.mcpServers) ? current.mcpServers : {}) };
    // Off in the project itself, also for a server that is off for everyone now: turning it on for everyone later (or a new
    // server, saved off first and on only after this) never reaches a project of another organization.
    const heldOff = (name: string) =>
      Object.hasOwn(servers, name) && isRecord(servers[name]) && servers[name].enabled === false;
    const off = names.filter((name) => !limit.has(name) && !heldOff(name));
    if (off.length === 0) return 0;
    for (const name of off) servers[name] = { ...(isRecord(servers[name]) ? servers[name] : {}), enabled: false };
    try {
      await pool.call(
        environmentId,
        "server.updateSettings",
        { patch: { projectSettingsOverrides: { [projectId]: { ...current, mcpServers: servers } } } },
        timeoutMs,
      );
    } catch {
      throw failure("T3 Code didn't switch another organization's MCP servers off.", 502);
    }
    return off.length;
  });
}

/** Whether this T3 Code switches AI accounts per project (`projectSettingsOverrides[id].providerInstances`). */
export function supportsProjectInstances(settings: unknown): boolean {
  return isRecord(settings) && isRecord(settings.projectSettingsOverrides) && isRecord(settings.providerInstances);
}

/** What Kinbot holds in a bot's project (organization-connections.mts `Held`). */
export type HeldSwitches = { instances: string[]; text?: { instanceId: string; model: string } };
/** T3's text writing for a project (titles, branch names, commit messages, review guides): one model each. */
const TEXT_KEYS = ["textGenerationModelSelection", "sourceControlWriterModelSelection", "reviewGuideModelSelection"];
const sameSelection = (a: unknown, b: { instanceId: string; model: string } | undefined) =>
  isRecord(a) && !!b && a.instanceId === b.instanceId && a.model === b.model;

/**
 * (#306) A bot's T3 project runs only on its organization's AI accounts. Every provider instance `allowed` leaves out is
 * switched off in the project (`providerInstances[id].enabled = false`, T3's own per-project switch), so T3 itself refuses
 * a turn, a new thread, a delegate or a routine there on another organization's account, before it starts. T3 writes a
 * project's titles (and branch names, commit messages) with its text model, which the switch doesn't stop: when that is
 * another organization's, the project gets `textModel` (one of its own) for it.
 * `held` is what Kinbot set there before: of it, what the bot may use again is undone (the switch removed, the text model
 * given back to T3's own setting); a switch the owner set in T3 is never touched. Returns what is held now, or false when
 * that T3 Code can't switch accounts per project (the model guard is then the only line). Rejects when T3 Code didn't
 * answer or didn't keep the switches.
 */
export async function holdProviderInstancesToOrg({
  pool,
  environmentId,
  projectId,
  instances,
  allowed,
  held,
  textModel,
  timeoutMs = 15_000,
}: {
  pool: SettingsPool;
  environmentId: string | null | undefined;
  projectId: string;
  /** The accounts there are (T3's catalog); T3's own list of instances is added. */
  instances: readonly string[];
  /** The accounts the bot's organization may use, of the ones there are; null: no limit (everything held goes back). */
  allowed: (ids: string[]) => ReadonlySet<string> | null;
  held: HeldSwitches | null | undefined;
  /** A model of the organization's own accounts for T3's text writing; null: it has none. */
  textModel?: { instanceId: string; model: string } | null;
  timeoutMs?: number;
}): Promise<HeldSwitches | false> {
  if (!PROJECT_ID.test(projectId)) throw failure("Invalid project.");
  return withSettingsLock(environmentId, async () => {
    const settings = await readSettingsOrThrow(pool, environmentId, timeoutMs);
    if (!supportsProjectInstances(settings)) return false;
    const ids = [...new Set([...instances, ...Object.keys(settings.providerInstances)])];
    const limit = allowed(ids);
    const current = own(settings.projectSettingsOverrides, projectId) ?? {};
    const next: Record<string, any> = { ...current };
    const switches: Record<string, Record<string, unknown>> = {
      ...(isRecord(current.providerInstances) ? current.providerInstances : {}),
    };
    const isOff = (id: string) => isRecord(own(switches, id)) && switches[id]!.enabled === false;
    const before = held?.instances ?? [];
    const off = limit ? ids.filter((id) => !limit.has(id) && !isOff(id)) : [];
    const back = before.filter((id) => (!limit || limit.has(id)) && isOff(id));
    for (const id of off) switches[id] = { ...(isRecord(own(switches, id)) ? switches[id] : {}), enabled: false };
    for (const id of back) {
      const { enabled: _off, ...rest } = switches[id]!;
      if (Object.keys(rest).length) switches[id] = rest;
      else delete switches[id];
    }
    const nowHeld: HeldSwitches = {
      instances: [...new Set([...before.filter((id) => !back.includes(id) && isOff(id)), ...off])],
    };
    let changed = off.length > 0 || back.length > 0;
    if (changed) next.providerInstances = switches;
    // T3's text writing: the project's own model, else T3's.
    const textOn = (key: string) => (isRecord(current[key]) ? current[key] : (settings[key] ?? null));
    const foreign = TEXT_KEYS.some((key) => {
      const on = textOn(key);
      return isRecord(on) && typeof on.instanceId === "string" && !!limit && !limit.has(on.instanceId);
    });
    if (limit) {
      if (foreign && textModel && limit.has(textModel.instanceId)) {
        for (const key of TEXT_KEYS) next[key] = textModel;
        nowHeld.text = textModel;
        changed = true;
      } else if (held?.text) nowHeld.text = held.text;
    } else if (held?.text) {
      for (const key of TEXT_KEYS) if (sameSelection(current[key], held.text)) delete next[key];
      changed = true;
    }
    if (!changed) return nowHeld;
    let saved: any;
    try {
      saved = await pool.call(
        environmentId,
        "server.updateSettings",
        { patch: { projectSettingsOverrides: { [projectId]: next } } },
        timeoutMs,
      );
    } catch {
      throw failure("T3 Code didn't switch another organization's AI accounts off.", 502);
    }
    // A T3 Code that dropped the switches (an older schema) must not be counted on.
    const kept = own(own(saved?.projectSettingsOverrides, projectId), "providerInstances");
    if (isRecord(saved) && off.some((id) => own(kept, id)?.enabled !== false))
      throw failure("T3 Code didn't keep another organization's AI accounts off.", 502);
    return nowHeld;
  });
}
