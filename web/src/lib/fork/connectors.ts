// fork: Settings › Connectors (issue #82, part 1; "11 · Connectors" in docs/design). The data shape and the words:
// how Executor is set up from the app (the gateway checks the token and keeps it; the app only ever sees "••••last4"),
// what each connected app and each MCP server says about itself, and which bots use it. Nothing here knows React.
import type { Bot } from "../types";
import type { ExecutorApp } from "../executor";
import type { McpList, McpServer } from "../mcp";
import { appLine, appTone } from "./connectApps.ts";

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
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new SetupFailure("Kinbot isn't answering", "Check this device's connection and try again.", "offline");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const fields = record(body) ? body : {};
    const message =
      typeof fields.error === "string" && fields.error ? fields.error : "Something went wrong. Try again.";
    const title = typeof fields.title === "string" && fields.title ? fields.title : "Couldn't do that";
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

// ---------- the Executor card ----------

/** "Executor Cloud", or "Executor" at the address of a self-hosted one. */
export function executorTitle(settings: ExecutorSettings): string {
  return settings.backend === "cloud" ? "Executor Cloud" : "Executor (self-hosted)";
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The card's second line: where it is and how many apps work. `short` is the phone's: "acme-home · 3 apps". */
export function executorLine(settings: ExecutorSettings, connected: number | null, short = false): string {
  let host = "";
  try {
    host = settings.url ? new URL(settings.url).host : "";
  } catch {
    host = "";
  }
  const place =
    settings.backend === "cloud"
      ? settings.organization
        ? `Organization ${settings.organization}`
        : ""
      : [host, settings.organization ? `Organization ${settings.organization}` : ""].filter(Boolean).join(" · ");
  const apps = connected === null ? "" : short ? plural(connected, "app") : `${plural(connected, "app")} connected`;
  if (short) return [settings.backend === "cloud" ? settings.organization : host, apps].filter(Boolean).join(" · ");
  return [place, apps].filter(Boolean).join(" · ");
}

/** The state-sheet's green line after Test & save: where it is connected and how many apps there are. */
export function connectedLine(settings: ExecutorSettings, apps: number): { title: string; message: string } {
  const where = settings.organization || (settings.url ? new URL(settings.url).host : executorTitle(settings));
  return {
    title: `Connected to ${where}`,
    message: `${executorTitle(settings)} · ${plural(apps, "app")} available. Your bots can use the ones you connect.`,
  };
}

/** What an Executor listing that failed means for the person: a refused token is "sign in again", the rest is "not answering". */
export function executorProblem(error: string | undefined): { kind: "token" | "network"; text: string } | null {
  if (!error) return null;
  if (/rejected|token|unauthor/i.test(error))
    return { kind: "token", text: "Executor stopped accepting this token. Replace it to keep using your apps." };
  return { kind: "network", text: "Executor isn't answering right now. Your apps will show up when it does." };
}

// ---------- apps ----------

export type AppRow = {
  id: string;
  name: string;
  line: string;
  tone: "good" | "warn" | "quiet";
  /** A pill beside the name, only when the app needs something. */
  pill: string | null;
  action: "Sign in" | null;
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
      name: app.name,
      line: unknown
        ? (app.error ?? "Status unavailable")
        : appLine(app, app.status === "ready" ? "No sign-in needed" : "Not signed in yet"),
      tone: needs ? "warn" : unknown ? "quiet" : "good",
      pill: needs ? "Needs sign-in" : null,
      action: needs ? "Sign in" : null,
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
  if (bots.length === 0) return "No bots";
  if (bots.length === total) return total === 1 ? bots[0].name : "All bots";
  if (bots.length === 1) return `Only ${bots[0].name}`;
  const names = bots
    .slice(0, 2)
    .map((bot) => bot.name)
    .join(", ");
  return bots.length > 2 ? `${names} +${bots.length - 2}` : names;
}

export type McpStatus = {
  tone: "good" | "warn" | "bad" | "quiet";
  label: "Ready" | "Signed in" | "Needs sign-in" | "Failed" | "Off";
  /** Under the name, where the command or address would be: why it failed. */
  reason: string | null;
  action: "Sign in" | "Fix" | null;
};

/** A stored secret is a value the gateway holds; a `{ stored: false }` is one the server needs and nobody entered. */
function missingSecret(server: McpServer): string | null {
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
  const secret = missingSecret(server);
  if (secret) return { tone: "bad", label: "Failed", reason: `${secret} is missing`, action: "Fix" };
  if (facts.gateway === "signed-out" || facts.needsSignIn)
    return { tone: "warn", label: "Needs sign-in", reason: null, action: "Sign in" };
  if (!server.enabled && facts.usedBy === 0) return { tone: "quiet", label: "Off", reason: null, action: null };
  if (facts.gateway === "signed-in") return { tone: "good", label: "Signed in", reason: null, action: null };
  return { tone: "good", label: "Ready", reason: null, action: null };
}

/** The server's command line or address, shortened the way a row can hold it. */
export function mcpSummary(server: McpServer): string {
  return server.command !== undefined ? [server.command, ...(server.args ?? [])].join(" ") : (server.url ?? "");
}

export function matchesServer(name: string, server: McpServer, query: string): boolean {
  const q = query.trim().toLocaleLowerCase();
  return !q || `${name} ${mcpSummary(server)}`.toLocaleLowerCase().includes(q);
}
