// fork: adding connectors and choosing which bots get them (issue #82, part 2). The gateway reads the other AI apps' config files and
// saves what the person picks (`/api/mcp/import`); this file is the app's side of that, the per-bot choice for an MCP server (T3's own
// per-project switch, planned here as the fewest writes) and for Executor (the gateway's list of the bots that don't get it), and
// the words the add dialog uses. Pure functions are tested without a page; the calls go through the same `fetch` as the rest.
import { t } from "../i18n.ts";
import type { Bot } from "../types";
import { asInput, mcpApi, type McpList, type McpServer } from "../mcp.ts";
import { botsLabel } from "./connectors.ts";

// ---------- Import ----------

export type VariableView = {
  name: string;
  secret: boolean;
  reference: boolean;
  missing: boolean;
  value: string | null;
};
export type FoundServer = {
  key: string;
  name: string;
  original: string;
  transport: "stdio" | "http";
  summary: string;
  scope?: string;
  disabled: boolean;
  warnings: string[];
  variables: VariableView[];
  /** Credentials found inside its command line or address, named. They are never copied. */
  argSecrets: string[];
  /** What changes how it runs beyond its command, in words (a shell, NODE_OPTIONS, PATH…). */
  risks: string[];
  /** Of what is shown: sent back with the import, which refuses the server if its file no longer says this. */
  fingerprint: string;
  existing: "same" | "name" | null;
};
export type FoundSource = {
  id: "claude-code" | "codex" | "claude-desktop" | "cursor";
  label: string;
  shown: string;
  found: boolean;
  error?: string;
  servers: FoundServer[];
};
export type ImportItem = { key: string; fingerprint: string; name?: string; copySecrets?: boolean };
export type ImportResult =
  | { key: string; ok: true; name: string; leftOut: string[]; enabled: boolean }
  | { key: string; ok: false; error: string };

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(record(body) && typeof body.error === "string" ? body.error : `HTTP ${response.status}`);
  return body as T;
}

/** A server as an older gateway sent it: the fields the page now shows are there, empty. */
const complete = (source: FoundSource): FoundSource => ({
  ...source,
  servers: (Array.isArray(source.servers) ? source.servers : []).map((server) => ({
    ...server,
    argSecrets: Array.isArray(server.argSecrets) ? server.argSecrets : [],
    risks: Array.isArray(server.risks) ? server.risks : [],
    fingerprint: typeof server.fingerprint === "string" ? server.fingerprint : "",
  })),
});

export type FoundSources = { sources: FoundSource[]; unavailable?: string };

export const importApi = {
  // An answer that isn't a list of sources is no sources: the page says nothing was found instead of failing.
  // `unavailable` is the plain reason Import can't be used here (a profile of its own).
  sources: async (signal?: AbortSignal): Promise<FoundSources> => {
    // A device that isn't the computer Kinbot runs on is told so (403): that is the same as "not available here", with the gateway's words.
    const response = await fetch("/api/mcp/import/sources", { signal });
    const body: unknown = await response.json().catch(() => ({}));
    if (response.status === 403 && record(body) && typeof body.error === "string")
      return { sources: [], unavailable: body.error };
    if (!response.ok)
      throw new Error(record(body) && typeof body.error === "string" ? body.error : `HTTP ${response.status}`);
    const found = record(body) ? body : {};
    return {
      sources: Array.isArray(found.sources) ? (found.sources as FoundSource[]).map(complete) : [],
      ...(typeof found.unavailable === "string" && found.unavailable ? { unavailable: found.unavailable } : {}),
    };
  },
  run: (items: ImportItem[]) =>
    call<{ results: ImportResult[] }>("/api/mcp/import", { method: "POST", body: JSON.stringify({ items }) }).then(
      (body) => body.results,
    ),
};

/** The servers a source offers that aren't added yet, which is what "Import 4 servers" counts. */
export const importable = (source: FoundSource) => source.servers.filter((server) => server.existing === null);

/** "2 keys" or "1 key", for a server whose credentials stay behind unless the person copies them. */
export const keysLine = (server: FoundServer) => {
  const keys = server.variables.filter((variable) => variable.secret).length;
  return keys === 0 ? null : t("connect.key", { count: keys });
};

// ---------- does it ask for a sign-in? ----------

/** What the gateway found out about an address (`server/fork-mcp-oauth-probe.mts`). */
export type ProbeResult =
  | { status: "open" }
  | { status: "oauth"; registration: "cimd" | "dynamic" | "manual"; authorizationServer: string; scopes: string[] }
  | { status: "credentials"; reason: string }
  | { status: "unreachable"; reason: string };

export const probeApi = {
  run: (url: string, signal?: AbortSignal): Promise<ProbeResult> =>
    call<ProbeResult>("/api/mcp/probe", { method: "POST", body: JSON.stringify({ url }), signal }).then((body) =>
      record(body) && typeof body.status === "string"
        ? body
        : { status: "unreachable", reason: "Kinbot couldn't ask." },
    ),
};

/** The address as something worth asking about: a whole http(s) address, not a half-typed one. */
export function probeTarget(text: string): string {
  try {
    const url = new URL(text.trim());
    if (!/^https?:$/.test(url.protocol)) return "";
    const named = url.hostname.includes(".") || url.hostname === "localhost" || url.hostname.startsWith("[");
    return named ? url.href : "";
  } catch {
    return "";
  }
}

/** Who the person signs in with, from the authorization server's address. */
export const signInHost = (authorizationServer: string) => {
  try {
    return new URL(authorizationServer).hostname;
  } catch {
    return authorizationServer;
  }
};

// ---------- which bots ----------

export type BotsChoice = { mode: "all" } | { mode: "some"; slugs: string[] };

export type Target = { bot: Pick<Bot, "slug" | "name">; projectId: string };

/** The bots a choice covers, of the ones that can be chosen. */
export function chosen(choice: BotsChoice, targets: readonly Target[]): Target[] {
  return choice.mode === "all" ? [...targets] : targets.filter((target) => choice.slugs.includes(target.bot.slug));
}

/** A choice from the bots that are on now: all of them is "All bots". */
export function choiceOf(on: readonly string[], targets: readonly Target[]): BotsChoice {
  const slugs = targets.map((target) => target.bot.slug).filter((slug) => on.includes(slug));
  return slugs.length === targets.length ? { mode: "all" } : { mode: "some", slugs };
}

export type SwitchPlan = {
  /** The server's own switch afterwards, or null to leave it. */
  global: boolean | null;
  /** Per bot: take its own setting away (it follows the server), or switch it on for that bot alone. */
  bots: { projectId: string; op: "inherit" | "on" }[];
};

/**
 * The fewest writes that make exactly `want` the bots a server is on for. When every bot is wanted the server is on for everyone and
 * no bot keeps a setting of its own; otherwise it is off for everyone and each wanted bot is switched on alone. A bot that has its
 * own definition of the server (not just a switch) is left as it is.
 */
export function planSwitches(
  server: { enabled: boolean },
  targets: readonly { projectId: string; own: McpServer | undefined }[],
  want: ReadonlySet<string>,
): SwitchPlan {
  const free = targets.filter((target) => !(target.own?.url !== undefined || target.own?.command !== undefined));
  const all = free.length > 0 && free.every((target) => want.has(target.projectId));
  const global = all;
  const bots: SwitchPlan["bots"] = [];
  for (const target of free) {
    const wanted = want.has(target.projectId);
    if (wanted === global) {
      if (target.own?.enabled !== undefined) bots.push({ projectId: target.projectId, op: "inherit" });
    } else if (wanted) bots.push({ projectId: target.projectId, op: "on" });
  }
  return { global: global === server.enabled ? null : global, bots };
}

/** Makes a saved server on for exactly the bots in `choice`. Reads the list again, so a stale page can't undo another change. */
export async function applyBots(name: string, choice: BotsChoice, targets: readonly Target[], environmentId?: string) {
  const list: McpList = await mcpApi.list(environmentId);
  const server = list.servers[name];
  if (!server) return;
  const want = new Set(chosen(choice, targets).map((target) => target.projectId));
  const plan = planSwitches(
    server,
    targets.map((target) => ({ projectId: target.projectId, own: list.projects[target.projectId]?.[name] })),
    want,
  );
  if (plan.global !== null) await mcpApi.save(name, asInput(server, plan.global), environmentId);
  for (const step of plan.bots) {
    if (step.op === "inherit") await mcpApi.inherit(step.projectId, name, environmentId);
    else await mcpApi.saveForBot(step.projectId, name, { enabled: true }, environmentId);
  }
}

// ---------- Executor ----------

export type ConnectorBots = {
  executor: { except: string[] };
  /** The per-bot list can't be read (the file isn't a private file of yours): no bot gets Executor until it is fixed. */
  denied: boolean;
  codex: { unresolved: { name: string; command: string; reason?: "command" | "key-in-args" }[] };
};

export const connectorBotsApi = {
  get: (signal?: AbortSignal) =>
    call<Partial<ConnectorBots>>("/api/connectors/bots", { signal }).then((body): ConnectorBots => ({
      executor: { except: Array.isArray(body.executor?.except) ? body.executor.except : [] },
      denied: body.denied === true,
      codex: { unresolved: Array.isArray(body.codex?.unresolved) ? body.codex.unresolved : [] },
    })),
  setExecutorExcept: (except: string[]) =>
    call<Pick<ConnectorBots, "executor">>("/api/connectors/executor-bots", {
      method: "PUT",
      body: JSON.stringify({ except }),
    }),
};

/** The bots that get Executor, of the ones shown. */
export const executorBots = <B extends Pick<Bot, "slug">>(bots: readonly B[], except: readonly string[]): B[] =>
  bots.filter((bot) => !except.includes(bot.slug));

/** "All bots", "Atlas, Dev"…: the words beside a connector's faces for the bots that get it. */
export const connectorLabel = (on: readonly Pick<Bot, "name">[], total: number) => botsLabel(on, total);

/** The compatibility note a server shows beside its name: only a real exception, never a list of providers. */
export function compatNote(
  name: string,
  unresolved: readonly { name: string; reason?: "command" | "key-in-args" }[],
): string | null {
  const entry = unresolved.find((item) => item.name === name);
  if (!entry) return null;
  return entry.reason === "key-in-args"
    ? "Not in Codex: it has a key in its command"
    : "Not in Codex: command not found";
}

/** What the Executor screen says when the per-bot list can't be read, in plain words. */
export const EXECUTOR_DENIED_NOTE =
  "Kinbot can't read which bots get Executor, so no bot has it for now. Save your choice again to fix it.";
