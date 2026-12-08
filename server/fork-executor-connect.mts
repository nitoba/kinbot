// fork: Executor set up in the app (issue #82, part 1): checking a token, and the routes behind Settings › Connectors.
// The caller has already checked the user is signed in.
//   GET    /api/executor/settings          what is set up, where from, and "••••last4" (never the token)
//   POST   /api/executor/settings/detect   { backend, token, url? } -> { organization: string | null }: the organization
//                                          the token says it is for, when Executor can say
//   PUT    /api/executor/settings          { backend, token, url?, organization? } -> the view plus { apps }: checks the
//                                          token against Executor first and saves it only when Executor accepted it
//   DELETE /api/executor/settings          removes the saved token; an `.env` setup, if any, takes over again
// Executor has no sign-in an app like Kinbot can start to get a token: the person makes one at
// `https://app.executor.sh/account/tokens` (it is shown once) and pastes it. This file only verifies and keeps it.
// A failure is `{ error, title, code }` in plain words; the token is never in a message, a log line or a response.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ExecutorConfiguration } from "./executor-config.mts";
import {
  hasControl,
  MAX_TOKEN,
  tokenHint,
  type SavedExecutor,
  type SavedExecutorStore,
} from "./fork-executor-saved.mts";

export const CLOUD_API = "https://app.executor.sh";
/** Where a person creates a token on Executor Cloud. */
export const CLOUD_TOKENS_URL = `${CLOUD_API}/account/tokens`;
/** The apps Executor itself ships: they are not "your apps". Kinbot's own client leaves them out the same way. */
const BUILT_IN_APPS = new Set(["executor", "executor-admin"]);
const TIMEOUT_MS = 10_000;

export type SetupErrorCode =
  | "bad-address"
  | "bad-token"
  | "invalid-token"
  | "expired"
  | "wrong-org"
  | "needs-organization"
  | "unreachable"
  | "not-executor"
  | "failed";

const STATUS: Record<SetupErrorCode, number> = {
  "bad-address": 400,
  "bad-token": 400,
  "invalid-token": 422,
  expired: 422,
  "wrong-org": 422,
  "needs-organization": 422,
  unreachable: 502,
  "not-executor": 502,
  failed: 502,
};

export class ExecutorSetupError extends Error {
  readonly code: SetupErrorCode;
  readonly title: string;
  readonly status: number;
  constructor(code: SetupErrorCode, title: string, message: string) {
    super(message);
    this.code = code;
    this.title = title;
    this.status = STATUS[code];
  }
}

export type SetupInput = { backend: "cloud" | "self-hosted"; token: string; url?: string; organization?: string };
export type SetupOptions = { fetch?: typeof globalThis.fetch; cloudApi?: string; timeoutMs?: number };
export type TestResult = { backend: SetupInput["backend"]; organization: string; apps: number; apiUrl: string };

/** What a person pastes: the token, trimmed, and without a "Bearer " that came along with a copied header. */
export function cleanToken(value: unknown): string {
  const token = (typeof value === "string" ? value : "").trim().replace(/^bearer\s+/i, "");
  if (!token || token.length > MAX_TOKEN || /\s/.test(token) || hasControl(token)) {
    throw new ExecutorSetupError(
      "bad-token",
      "That doesn't look like a token",
      "Paste the token exactly as Executor showed it, in one piece and with no spaces.",
    );
  }
  return token;
}

const badAddress = () =>
  new ExecutorSetupError(
    "bad-address",
    "That address doesn't work",
    "Use a full address, like https://executor.home.lan. It can't have a username or password in it.",
  );

/** A self-hosted address: http or https, no username, password or query in it, no trailing slash. */
export function cleanAddress(value: unknown): string {
  let url: URL;
  try {
    url = new URL(typeof value === "string" ? value.trim() : "");
  } catch {
    throw badAddress();
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw badAddress();
  return url.href.replace(/\/$/, "");
}

const cleanOrganization = (value: unknown): string => {
  const organization = typeof value === "string" ? value.trim() : "";
  if (organization.length > 256 || hasControl(organization) || /[/\\?#]/.test(organization)) {
    throw new ExecutorSetupError(
      "wrong-org",
      "That organization name doesn't work",
      "Type the organization's name as Executor shows it, without slashes.",
    );
  }
  return organization;
};

const pickOrganization = (value: unknown): string | null => {
  if (typeof value === "string") return value.trim() || null;
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  for (const key of ["slug", "id"]) {
    const found = typeof entry[key] === "string" ? (entry[key] as string).trim() : "";
    if (found) return found;
  }
  return null;
};

/** The organization an Executor `GET /api/context` answer names, in any of the shapes it may come in; null when it says none or many. */
export function organizationFrom(context: unknown): string | null {
  if (!context || typeof context !== "object") return null;
  const value = context as Record<string, unknown>;
  for (const key of [
    "organization",
    "org",
    "currentOrganization",
    "activeOrganization",
    "organizationSlug",
    "organizationId",
  ]) {
    const found = pickOrganization(value[key]);
    if (found) return found;
  }
  if (Array.isArray(value.organizations) && value.organizations.length === 1)
    return pickOrganization(value.organizations[0]);
  return null;
}

/** Cloud's address: `EXECUTOR_CLOUD_API_URL` when it is a plain https address (as the environment setup requires), else Cloud's own. */
function cloudBase(configured: string | undefined): string {
  try {
    const url = new URL(configured?.trim() ?? "");
    if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash)
      return url.href.replace(/\/$/, "");
  } catch {
    // Not an address: Cloud's own.
  }
  return CLOUD_API;
}

function target(input: SetupInput, options: SetupOptions) {
  const api = input.backend === "cloud" ? cloudBase(options.cloudApi) : cleanAddress(input.url);
  return { api, where: input.backend === "cloud" ? "Executor Cloud" : api };
}

async function call(input: SetupInput, options: SetupOptions, path: string, organization?: string) {
  const { api, where } = target(input, options);
  const request = options.fetch ?? globalThis.fetch;
  try {
    return await request(api + path, {
      redirect: "error",
      signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${input.token}`,
        accept: "application/json",
        ...(organization ? { "x-executor-organization": organization } : {}),
      },
    });
  } catch {
    throw input.backend === "cloud"
      ? new ExecutorSetupError(
          "unreachable",
          "Executor isn't answering",
          "Kinbot couldn't reach Executor Cloud. Check this computer's internet connection and try again.",
        )
      : new ExecutorSetupError(
          "unreachable",
          "Executor isn't answering",
          `${where} didn't respond. Check the address, or that it's running.`,
        );
  }
}

/** Reads a small body only to tell "expired" from "invalid"; the text is never passed on. */
async function says(response: Response, pattern: RegExp): Promise<boolean> {
  try {
    return pattern.test((await response.text()).slice(0, 2048));
  } catch {
    return false;
  }
}

async function rejected(response: Response, input: SetupInput, organization: string): Promise<never> {
  const { where } = target(input, {});
  if (response.status === 401) {
    if (await says(response, /expired/i))
      throw new ExecutorSetupError(
        "expired",
        "That token has expired",
        "Create a new one in Executor and paste it here.",
      );
    await response.body?.cancel().catch(() => {});
    throw new ExecutorSetupError(
      "invalid-token",
      "That token didn't work",
      "Executor said it's invalid or expired. Create a new one and paste it again.",
    );
  }
  await response.body?.cancel().catch(() => {});
  if (response.status === 403)
    throw new ExecutorSetupError(
      "wrong-org",
      "This token can't use that organization",
      `Executor doesn't give this token access to “${organization}”. A token made for one organization only works there: check the name, or create a token for it.`,
    );
  if (response.status === 404)
    throw new ExecutorSetupError(
      "wrong-org",
      "Wrong organization",
      input.backend === "cloud"
        ? `Executor doesn't know an organization called “${organization}”. Check the name.`
        : `${where} answered, but has no organization called “${organization}”. Check the address and the name.`,
    );
  throw new ExecutorSetupError(
    "failed",
    "Executor couldn't check this",
    `Executor answered with an error (${response.status}). Try again in a moment.`,
  );
}

/**
 * The organization the token is for, asked of `GET /api/context`. Null when Executor says none or doesn't have the
 * route; a refused token or an Executor that doesn't answer is the same error `testExecutor` gives.
 */
const DETECTED = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/**
 * What Executor said the organization is, kept only when it looks like a slug or an id. Text from the remote side is never
 * passed on (it ends up in messages and in a path), so anything else is "it didn't say": the person types the name.
 */
function usableOrganization(found: string | null): string | null {
  if (found === null) return null;
  let organization = "";
  try {
    organization = cleanOrganization(found);
  } catch {
    // Reported below, in the same words as any other answer that can't be used.
  }
  if (!DETECTED.test(organization)) {
    throw new ExecutorSetupError(
      "needs-organization",
      "Which organization?",
      "Executor's answer for this token's organization wasn't one Kinbot can use. Type its name: the part after /org/ in its address.",
    );
  }
  return organization;
}

export async function detectOrganization(input: SetupInput, options: SetupOptions = {}): Promise<string | null> {
  const token = cleanToken(input.token);
  const known = cleanOrganization(input.organization);
  const checked = { ...input, token };
  const response = await call(checked, options, "/api/context", known || undefined);
  if (response.status === 401) return rejected(response, checked, known);
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  let found: string | null;
  try {
    found = organizationFrom(await response.json());
  } catch {
    return null;
  }
  return usableOrganization(found);
}

/**
 * Asks Executor for the apps of the organization, which needs the token to be good, the organization to exist and the
 * token to reach it. Throws an `ExecutorSetupError` in plain words for each way that can go wrong.
 */
export async function testExecutor(input: SetupInput, options: SetupOptions = {}): Promise<TestResult> {
  const token = cleanToken(input.token);
  const checked = { ...input, token };
  const { api } = target(checked, options);
  let organization = cleanOrganization(input.organization);
  if (!organization) organization = (await detectOrganization(checked, options)) ?? "";
  if (!organization && checked.backend === "cloud") {
    throw new ExecutorSetupError(
      "needs-organization",
      "Which organization?",
      "Executor didn't say which organization this token is for. Type its name: the part after /org/ in its address.",
    );
  }
  // A self-hosted Executor with nothing said uses its default organization, as the `.env` setup does.
  const asked = organization || "executor";
  const response = await call(checked, options, `/api/organizations/${encodeURIComponent(asked)}/apps`);
  if (!response.ok) return rejected(response, checked, asked);
  let apps: unknown;
  try {
    apps = await response.json();
  } catch {
    apps = null;
  }
  if (!Array.isArray(apps)) {
    throw new ExecutorSetupError(
      "not-executor",
      "That isn't Executor",
      `Something answered at ${checked.backend === "cloud" ? "Executor Cloud" : api}, but not the way Executor does. Check the address.`,
    );
  }
  const count = apps.filter(
    (app) => app && typeof app === "object" && !BUILT_IN_APPS.has((app as { slug?: unknown }).slug as string),
  ).length;
  return { backend: checked.backend, organization, apps: count, apiUrl: api };
}

export type SettingsView = {
  /** `app`: saved in Kinbot. `env`: the `EXECUTOR_*` variables. `none`: not set up. */
  source: "app" | "env" | "none";
  backend: "cloud" | "self-hosted";
  configured: boolean;
  organization: string | null;
  /** The address people sign in at; Cloud's or the self-hosted one. */
  url: string | null;
  hasToken: boolean;
  /** "••••3f9a" for a token saved in Kinbot, else null. An `.env` token is never shown, not even its end. */
  tokenHint: string | null;
  tokensUrl: string;
};

export function settingsView(saved: SavedExecutor | null, configuration: ExecutorConfiguration): SettingsView {
  const profile = configuration.profile;
  const hasToken = Boolean(profile?.credential);
  // The saved token is what the gateway runs on only when the active profile carries exactly it.
  const fromApp = Boolean(
    saved && profile?.credential?.source === "environment" && profile.credential.value === saved.token,
  );
  return {
    source: fromApp ? "app" : profile ? "env" : "none",
    backend: profile?.kind ?? saved?.backend ?? "cloud",
    configured: Boolean(profile),
    organization: profile?.organization ?? null,
    url: profile?.publicUrl ?? null,
    hasToken,
    tokenHint: fromApp && saved ? tokenHint(saved.token) : null,
    tokensUrl: CLOUD_TOKENS_URL,
  };
}

export function createExecutorSetupRoutes({
  store,
  configuration,
  changed,
  send,
  readBody,
  requireJson,
  checkOrigin,
  options = {},
}: {
  store: SavedExecutorStore;
  /** The configuration the gateway runs on now. */
  configuration: () => ExecutorConfiguration;
  /** Told after the saved setup changed: the gateway rebuilds its configuration and every bot's tool config. */
  changed: () => void | Promise<void>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  /** Tests give their own `fetch` and a short timeout. */
  options?: SetupOptions;
}) {
  const noStore = { "cache-control": "no-store" };
  const view = () => settingsView(store.read(), configuration());
  let busy = false;
  /** One change at a time: a second click while Executor is being asked would race the first. */
  async function exclusive<T>(run: () => Promise<T>): Promise<T> {
    if (busy) throw Object.assign(new Error("Executor is already being checked. Wait a moment."), { status: 409 });
    busy = true;
    try {
      return await run();
    } finally {
      busy = false;
    }
  }
  const fail = (res: ServerResponse, error: unknown) => {
    if (error instanceof ExecutorSetupError) {
      return send(res, error.status, { error: error.message, title: error.title, code: error.code }, noStore);
    }
    throw error;
  };
  const input = async (req: IncomingMessage): Promise<SetupInput> => {
    requireJson(req);
    const body = await readBody(req);
    const value = body && typeof body === "object" ? body : {};
    if (value.backend !== "cloud" && value.backend !== "self-hosted")
      throw Object.assign(new Error("backend must be cloud or self-hosted"), { status: 400 });
    return {
      backend: value.backend,
      token: value.token,
      url: value.url,
      organization: value.organization,
    };
  };

  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const detect = url.pathname === "/api/executor/settings/detect";
      if (url.pathname !== "/api/executor/settings" && !detect) return false;
      if (req.method === "GET" && !detect) return (send(res, 200, view(), noStore), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      try {
        if (detect && req.method === "POST") {
          const organization = await detectOrganization(await input(req), options);
          return (send(res, 200, { organization }, noStore), true);
        }
        if (req.method === "PUT" && !detect) {
          const body = await input(req);
          const result = await exclusive(async () => {
            const tested = await testExecutor(body, options);
            await store.save({
              backend: body.backend,
              organization: tested.organization,
              url: body.backend === "self-hosted" ? tested.apiUrl : null,
              token: cleanToken(body.token),
            });
            await changed();
            return tested;
          });
          return (send(res, 200, { ...view(), apps: result.apps }, noStore), true);
        }
        if (req.method === "DELETE" && !detect) {
          await exclusive(async () => {
            await store.clear();
            await changed();
          });
          return (send(res, 200, view(), noStore), true);
        }
      } catch (error) {
        return (fail(res, error), true);
      }
      return false;
    },
  };
}
