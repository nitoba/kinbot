// Settings › Connectors (issue #82, part 1; "11 · Connectors" in docs/design). The data shape and the words:
// how Executor is set up from the app (the gateway checks the token and keeps it; the app only ever sees "••••last4"),
// what each connected app and each MCP server says about itself, and which bots use it. Nothing here knows React.
import { t } from "../i18n.ts";
import { withOrganization } from "./orgRequest.ts";
import type { Bot } from "../types";
import type { ExecutorApp } from "../executor";
import type { McpList, McpServer } from "../mcp";
import { plainText } from "../../../../shared/plain-text.mts";
import type { ExecutorCopies } from "../../../../shared/executor-copies.mts";
import { maskedSummary } from "../../../../shared/mcp-import.mts";
import { appLine, appTone } from "./connectApps.ts";
import { foldIncludes } from "../../../../shared/fold.mts";

export type Backend = "cloud" | "self-hosted";

/** What the gateway says is set up. `source` is where from: the app (removable here), the `.env` file, or nowhere. */
export type ExecutorSettings = {
  source: "app" | "env" | "none";
  backend: Backend;
  configured: boolean;
  organization: string | null;
  url: string | null;
  hasToken: boolean;
  tokenHint: string | null;
  tokensUrl: string;
};

export type SetupInput = { backend: Backend; token: string; url?: string; organization?: string };

/** A refusal in plain words: `title` is the headline and `message` the sentence under it. */
export class SetupFailure extends Error {
  readonly title: string;
  readonly code: string;
  constructor(title: string, message: string, code: string) {
    super(message);
    this.title = title;
    this.code = code;
  }
}

/** An error that is about Executor not being reachable or answering badly (amber), not about what the person gave (red). */
export const isSoftFailure = (failure: SetupFailure) =>
  ["unreachable", "failed", "not-executor", "offline"].includes(failure.code);

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (field: unknown) => (typeof field === "string" && field ? field : null);

function parseSettings(value: unknown): ExecutorSettings {
  if (!record(value)) throw new Error("invalid");
  const backend = value.backend === "self-hosted" ? "self-hosted" : "cloud";
  const source = value.source === "app" || value.source === "env" ? value.source : "none";
  return {
    source,
    backend,
    configured: value.configured === true,
    organization: text(value.organization),
    url: text(value.url),
    hasToken: value.hasToken === true,
    tokenHint: text(value.tokenHint),
    tokensUrl: text(value.tokensUrl) ?? "https://app.executor.sh/account/tokens",
  };
}

async function request<T>(path: string, parse: (value: unknown) => T, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: withOrganization(init?.body ? { "content-type": "application/json" } : undefined),
    });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new SetupFailure(t("connectors.setup.offline.title"), t("connectors.setup.offline.text"), "offline");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const fields = record(body) ? body : {};
    const message = typeof fields.error === "string" && fields.error ? fields.error : t("connectors.setup.failed.text");
    const title = typeof fields.title === "string" && fields.title ? fields.title : t("connectors.setup.failed.title");
    throw new SetupFailure(title, message, typeof fields.code === "string" ? fields.code : "failed");
  }
  return parse(body);
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const executorSetupApi = {
  get: (signal?: AbortSignal) => request("/api/executor/settings", parseSettings, { signal }),
  /** The organization the token says it is for, or null when Executor can't say. Saves nothing. */
  detect: (input: SetupInput, signal?: AbortSignal) =>
    request(
      "/api/executor/settings/detect",
      (value) =>
        record(value) && typeof value.organization === "string" && value.organization ? value.organization : null,
      { ...json("POST", input), signal },
    ),
  /** Checks the token with Executor and saves it only when Executor accepted it. */
  save: (input: SetupInput) =>
    request(
      "/api/executor/settings",
      (value) => ({
        settings: parseSettings(value),
        apps: record(value) && typeof value.apps === "number" ? value.apps : 0,
      }),
      json("PUT", input),
    ),
  disconnect: () => request("/api/executor/settings", parseSettings, json("DELETE")),
};

/** (#174) The old copies of the token. Null from a gateway that doesn't say. */
const parseCopies = (value: unknown): ExecutorCopies | null =>
  record(value) && typeof value.found === "boolean"
    ? {
        found: value.found,
        inUse: value.inUse === true,
        bots: Array.isArray(value.bots) ? value.bots.filter((slug) => typeof slug === "string") : [],
        worktrees: typeof value.worktrees === "number" ? value.worktrees : 0,
        env: value.env === true,
      }
    : null;

export const executorCopiesApi = {
  get: (signal?: AbortSignal) => request("/api/executor/copies", parseCopies, { signal }),
  /** The person revoked the old token. */
  revoked: () => request("/api/executor/copies/revoked", parseCopies, json("POST", {})),
};

// ---------- the Executor card ----------

/** "Executor Cloud", or "Executor" at the address of a self-hosted one. */
export function executorTitle(settings: ExecutorSettings): string {
  return settings.backend === "cloud" ? t("connectors.executor.cloud") : t("connectors.executor.selfHosted");
}

/** The card's second line: where it is and how many apps work. `short` is the phone's: "acme-home · 3 apps". */
export function executorLine(settings: ExecutorSettings, connected: number | null, short = false): string {
  let host = "";
  try {
    host = settings.url ? new URL(settings.url).host : "";
  } catch {
    host = "";
  }
  const org = settings.organization ? t("connectors.executor.organization", { name: settings.organization }) : "";
  const place = settings.backend === "cloud" ? org : [host, org].filter(Boolean).join(" · ");
  const apps =
    connected === null
      ? ""
      : short
        ? t("connectors.apps.count", { count: connected })
        : t("connectors.apps.countConnected", { count: connected });
  if (short) return [settings.backend === "cloud" ? settings.organization : host, apps].filter(Boolean).join(" · ");
  return [place, apps].filter(Boolean).join(" · ");
}

/** The state-sheet's green line after Test & save: where it is connected and how many apps there are. */
export function connectedLine(settings: ExecutorSettings, apps: number): { title: string; message: string } {
  const where = settings.organization || (settings.url ? new URL(settings.url).host : executorTitle(settings));
  return {
    title: t("connectors.executor.connectedTo", { where }),
    message: t("connectors.executor.connectedLine", { executor: executorTitle(settings), count: apps }),
  };
}

/** What an Executor listing that failed means for the person: a refused token is "sign in again", the rest is "not answering". */
export function executorProblem(error: string | undefined): { kind: "token" | "network"; text: string } | null {
  if (!error) return null;
  if (/rejected|token|unauthor/i.test(error)) return { kind: "token", text: t("connectors.executor.problem.token") };
  return { kind: "network", text: t("connectors.executor.problem.network") };
}

// ---------- apps ----------

export type AppRow = {
  id: string;
  name: string;
  line: string;
  tone: "good" | "warn" | "quiet";
  /** A pill beside the name, only when the app needs something. */
  pill: string | null;
  /** "sign-in" when the app needs the person to sign in again. */
  action: "sign-in" | null;
  app: ExecutorApp;
};

/** One row per app Executor lists, in Executor's own order. */
export function appRows(apps: readonly ExecutorApp[]): AppRow[] {
  return apps.map((app): AppRow => {
    const tone = appTone(app);
    const unknown = app.status === "unknown";
    const needs = tone === "reconnect" || app.status === "needs-connection";
    return {
      id: app.id,
      name: plainText(app.name),
      line: plainText(
        unknown
          ? (app.error ?? t("connectors.app.unavailable"))
          : appLine(app, app.status === "ready" ? t("connectors.app.noSignIn") : t("connectors.app.notSignedIn")),
      ),
      tone: needs ? "warn" : unknown ? "quiet" : "good",
      pill: needs ? t("connectors.status.needsSignIn") : null,
      action: needs ? "sign-in" : null,
      app,
    };
  });
}

export const connectedCount = (apps: readonly ExecutorApp[]) => apps.filter((app) => app.status === "connected").length;

// ---------- MCP servers ----------

export type McpTarget = { bot: Bot; projectId: string };

/** Which bots a server is on for: the server's own switch, unless a bot has its own. */
export function botsUsing(name: string, server: McpServer, list: McpList, targets: readonly McpTarget[]) {
  const on = targets.filter(({ projectId }) => (list.projects[projectId]?.[name]?.enabled ?? server.enabled) === true);
  return { on: on.map((target) => target.bot), total: targets.length };
}

/** "All bots", "Only Dev", "Atlas, Dev" or "No bots": the words the board shows beside the faces. */
export function botsLabel(bots: readonly Pick<Bot, "name">[], total: number): string {
  if (total === 0) return "";
  if (bots.length === 0) return t("connectors.bots.none");
  if (bots.length === total) return total === 1 ? bots[0].name : t("connectors.bots.all");
  if (bots.length === 1) return t("connectors.bots.only", { name: bots[0].name });
  const names = bots
    .slice(0, 2)
    .map((bot) => bot.name)
    .join(", ");
  return bots.length > 2 ? t("connectors.bots.more", { names, count: bots.length - 2 }) : names;
}

/** "Off for Beta" or "On for 2 bots": the bots on this machine whose own switch differs from the tool's. */
export function exceptionNote(list: McpList, name: string, targets: readonly McpTarget[]): string | null {
  const on = list.servers[name]?.enabled === true;
  const differ = targets.filter(({ projectId }) => (list.projects[projectId]?.[name]?.enabled ?? on) !== on);
  if (differ.length === 0) return null;
  return differ.length === 1
    ? t(on ? "connectors.exception.offFor" : "connectors.exception.onFor", { name: differ[0].bot.name })
    : t(on ? "connectors.exception.offForMany" : "connectors.exception.onForMany", { count: differ.length });
}

export type McpStatus = {
  tone: "good" | "warn" | "bad" | "quiet";
  /** The state, whatever the language: what a test or a style reads. */
  kind: "ready" | "signed-in" | "needs-sign-in" | "failed" | "off";
  /** The state in the person's words. */
  label: string;
  /** Under the name, where the command or address would be: why it failed. */
  reason: string | null;
  /** "sign-in" asks the person to sign in; "fix" opens the server to give it what it lacks (a key). */
  action: "sign-in" | "fix" | null;
};

/** A stored secret is a value the gateway holds; a `{ stored: false }` is one the server needs and nobody entered. */
export function missingSecret(server: McpServer): string | null {
  for (const values of [server.env, server.headers]) {
    for (const [key, value] of Object.entries(values ?? {})) {
      if (typeof value === "object" && value.stored === false) return key;
    }
  }
  return null;
}

/**
 * What a server's row says, from what the app already knows: T3's own switch, the gateway's sign-in, a sign-in an agent
 * asked for, and a secret that was never entered. It starts nothing: a server is only run when a bot uses it (the
 * editor's "Verify" does the real handshake).
 */
export function mcpStatus(
  server: McpServer,
  facts: { gateway: "signed-in" | "signed-out" | null; needsSignIn: boolean; usedBy: number },
): McpStatus {
  // Off for everyone: nothing waits for the person, whatever it lacks.
  if (!server.enabled && facts.usedBy === 0)
    return { tone: "quiet", kind: "off", label: t("connectors.status.off"), reason: null, action: null };
  const secret = missingSecret(server);
  if (secret)
    return {
      tone: "bad",
      kind: "failed",
      label: t("connectors.status.failed"),
      reason: t("connectors.status.missingKey", { name: secret }),
      action: "fix",
    };
  if (facts.gateway === "signed-out" || facts.needsSignIn)
    return {
      tone: "warn",
      kind: "needs-sign-in",
      label: t("connectors.status.needsSignIn"),
      reason: null,
      action: "sign-in",
    };
  if (facts.gateway === "signed-in")
    return { tone: "good", kind: "signed-in", label: t("connectors.status.signedIn"), reason: null, action: null };
  return { tone: "good", kind: "ready", label: t("connectors.status.ready"), reason: null, action: null };
}

/** The server's command line or address, shortened the way a row can hold it. */
export function mcpSummary(server: McpServer): string {
  return server.command !== undefined ? [server.command, ...(server.args ?? [])].join(" ") : (server.url ?? "");
}

/** The same with every credential in it masked (a `?key=`, the value after `--token`): what a screen shows until it is asked for more. */
export function mcpShown(server: McpServer): string {
  return plainText(
    maskedSummary({
      transport: server.command !== undefined ? "stdio" : "http",
      command: server.command,
      args: server.args,
      url: server.url,
    }),
  );
}

export function matchesServer(name: string, server: McpServer, query: string): boolean {
  return foldIncludes(`${name} ${mcpSummary(server)}`, query);
}
