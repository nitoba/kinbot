// Executor set up in the app (issue #82, part 1). What a person saves in Settings › Connectors is the gateway's own
// secret state, kept apart from the user-editable files:
//   - the token never goes in settings.json, in a bot's folder or back to the browser (the app sees "••••last4");
//   - it lives in the keys' folder (`~/.config/kinbot/keys/<install>/executor.json`, mode 600), which the isolation
//     wrapper hides whole and which the gateway checks before every write (`beforeWrite`), like the password hash.
// The gateway reads this first and falls back to the `EXECUTOR_*` variables, so a setup in the environment keeps working. A
// token in KINBOT_HOME's `.env` moves here once no older version can come back (`executor-copies.mts`), and a new one set there
// takes its place. Nothing here talks to Executor: `executor-connect.mts` tests a token, and the gateway holds the resulting configuration.
import { promises as fs, closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { executorConfiguration, type ExecutorConfiguration } from "./executor-config.mts";
import { replaceFile } from "./safe-write.mts";

export type SavedExecutor = {
  backend: "cloud" | "self-hosted";
  /** A self-hosted Executor may have none: its default organization is then used (`executor`). */
  organization: string;
  /** The address of a self-hosted Executor; null for Cloud. */
  url: string | null;
  token: string;
  savedAt: string;
  /** (#174) Moved here from `.env`: what is set there since then, the token or the address, wins over it. */
  fromEnv?: true;
};

/** The longest token the gateway keeps, and the same bound `executorCredential` puts on a token file. */
export const MAX_TOKEN = 4096;

/** The last four characters of a token, behind dots: enough to tell two tokens apart, too little to use. */
export function tokenHint(token: string): string {
  return token.length >= 16 ? `••••${token.slice(-4)}` : "••••";
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Whether a string holds a control character (a new line, a tab, a NUL…): none belongs in a token or a name. */
export const hasControl = (value: string) => [...value].some((char) => char.charCodeAt(0) < 32);

/** The saved shape, or null for anything else: a file edited by hand is ignored, never half-used. */
export function parseSaved(raw: unknown): SavedExecutor | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const backend = value.backend;
  const token = text(value.token).trim();
  const organization = text(value.organization).trim();
  const url = text(value.url).trim();
  if (backend !== "cloud" && backend !== "self-hosted") return null;
  if (!token || token.length > MAX_TOKEN || /\s/.test(token)) return null;
  if (organization.length > 256 || hasControl(organization)) return null;
  if (backend === "cloud" && !organization) return null;
  if (backend === "self-hosted" && !url) return null;
  return {
    backend,
    organization,
    url: backend === "self-hosted" ? url : null,
    token,
    savedAt: text(value.savedAt),
    ...(value.fromEnv === true ? { fromEnv: true as const } : {}),
  };
}

/**
 * The file's text, read the way `executorCredential` reads a token file: the file itself and never a link at its name
 * (O_NOFOLLOW), a regular file of the user's own, closed to group and others, and small. Anything else is a file a bot or
 * another user could have put there, so it is refused (null), never read.
 */
export function readPrivate(file: string): string | null {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(descriptor);
    if (!stat.isFile() || stat.size > 16_384) return null;
    if (process.platform !== "win32") {
      if (stat.mode & 0o077) return null;
      if (process.getuid && stat.uid !== process.getuid()) return null;
    }
    return readFileSync(descriptor, "utf8");
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/**
 * The saved setup, read from one file. `read` is synchronous (the gateway reads it where it builds a bot's tool
 * config) and cached; a change goes through `save` and `clear`, which check the keys' folder first.
 */
export function createSavedExecutorStore(
  file: string,
  { beforeWrite, warn = console.warn }: { beforeWrite?: () => void; warn?: (message: string) => void } = {},
) {
  let cache: SavedExecutor | null | undefined;
  const read = (): SavedExecutor | null => {
    if (cache !== undefined) return cache;
    try {
      const body = readPrivate(file);
      cache = body === null ? null : parseSaved(JSON.parse(body));
      if (body === null && lstatSync(file, { throwIfNoEntry: false }))
        warn("Executor: the saved setup file isn't a private file of yours, so it is ignored (never its contents).");
    } catch {
      cache = null;
    }
    return cache;
  };
  return {
    read,
    async save(value: Omit<SavedExecutor, "savedAt">) {
      const saved = parseSaved({ ...value, savedAt: new Date().toISOString() });
      if (!saved) throw Object.assign(new Error("Executor details are not valid"), { status: 400 });
      beforeWrite?.();
      await replaceFile(file, JSON.stringify(saved, null, 2) + "\n", 0o600);
      cache = saved;
      return saved;
    },
    async clear() {
      beforeWrite?.();
      await fs.rm(file, { force: true });
      cache = null;
    },
  };
}
export type SavedExecutorStore = ReturnType<typeof createSavedExecutorStore>;

const isSet = (env: Record<string, string | undefined>, key: string) => Boolean(env[key]?.trim());

/**
 * The environment with the setup in `saved` laid over it. One saved in the app wins over the variables. One that moved out of
 * `.env` (`fromEnv`) is still `.env`'s: what is set there now, the token or the address, wins, and it only fills in the rest.
 */
export function executorEnvironment(
  saved: SavedExecutor | null,
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const next = { ...env };
  if (!saved) return next;
  const cloud = saved.backend === "cloud";
  const token = cloud ? "EXECUTOR_CLOUD_TOKEN" : "EXECUTOR_TOKEN";
  const keepsEnv = Boolean(saved.fromEnv);
  if (!keepsEnv || !isSet(env, "EXECUTOR_BACKEND")) next.EXECUTOR_BACKEND = saved.backend;
  if (!keepsEnv || !isSet(env, cloud ? "EXECUTOR_CLOUD_ORG" : "EXECUTOR_URL")) {
    next[cloud ? "EXECUTOR_CLOUD_ORG" : "EXECUTOR_ORG"] = saved.organization;
    if (!cloud) next.EXECUTOR_URL = saved.url ?? undefined;
    // These belong to the address in the variables.
    for (const key of cloud ? ["EXECUTOR_CLOUD_MCP_URL"] : ["EXECUTOR_PUBLIC_URL", "EXECUTOR_MCP_URL"])
      delete next[key];
  }
  if (!keepsEnv || !(isSet(env, token) || isSet(env, `${token}_FILE`))) {
    next[token] = saved.token;
    delete next[`${token}_FILE`];
  }
  return next;
}

/**
 * The configuration the gateway runs on: the saved setup over the environment (`executorEnvironment`). The saved profile
 * becomes the active one and is built by the same code that reads the variables, so every rule there (https for Cloud, no
 * credentials in an address, the MCP route matching the organization) holds for it too. The other backend's profile
 * still comes from the environment, as a backup that is never used by itself.
 */
export function executorConfigurationWith(
  saved: SavedExecutor | null,
  env: Record<string, string | undefined> = process.env,
  warn: (message: string) => void = console.warn,
): ExecutorConfiguration {
  if (!saved) return executorConfiguration(env);
  const next = executorEnvironment(saved, env);
  try {
    return executorConfiguration(next);
  } catch (error) {
    if (saved.fromEnv) {
      warn(
        `Executor: what .env sets is not usable (${error instanceof Error ? error.message : "invalid"}); using the setup that moved out of it.`,
      );
      return executorConfigurationWith({ ...saved, fromEnv: undefined }, env, warn);
    }
    // A saved address the rules refuse (the file was edited by hand): say so and run on the environment.
    warn(
      `Executor: the setup saved in the app is not usable (${error instanceof Error ? error.message : "invalid"}); using the environment's.`,
    );
    return executorConfiguration(env);
  }
}
