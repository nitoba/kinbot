// (#174) Where Executor's token still lies around, and its way out of `.env`.
//
// Before #101 each bot held the token in its folder, so it is in the bots' Git history and in the worktrees T3 made then. Kinbot
// doesn't rewrite either: Settings › Connectors says where they are and to revoke that token. What the owner says they revoked is
// kept as hashes in the keys' folder, so the notice goes.
import { constants, existsSync, promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { ExecutorCopies } from "../shared/executor-copies.mts";
import { BOT_TOOL_FILES, oldExecutorTokens } from "./bot-git.mts";
import { parseEnv } from "./env.mts";
import type { ExecutorProfile } from "./executor-config.mts";
import {
  executorConfigurationWith,
  executorEnvironment,
  parseSaved,
  readPrivate,
  type SavedExecutorStore,
} from "./executor-saved.mts";
import { envLine } from "./keys-move.mts";
import { replaceFile } from "./safe-write.mts";
import { executorTokenIn, tokenHash } from "./tool-file-tokens.mts";

/** The `.env` settings that hold Executor's token. */
const ENV_TOKENS = ["EXECUTOR_TOKEN", "EXECUTOR_CLOUD_TOKEN"] as const;
const envTokens = (text: string) => {
  const values = parseEnv(text);
  return ENV_TOKENS.flatMap((key) => (values[key]?.trim() ? [{ key, token: values[key]!.trim() }] : []));
};
const readText = (file: string) => fs.readFile(file, "utf8").catch(() => "");
const addresses = (profile: ExecutorProfile | null) =>
  profile && JSON.stringify([profile.kind, profile.organization, profile.apiUrl, profile.publicUrl, profile.mcpUrl]);

/**
 * (Once no older version can come back, like the other secrets: `keys-move.mts`.) Moves the token out of `.env`, into
 * `executor.json` unless a setup saved in the app is there. A token that isn't the one in use is kept in the keys' folder's `aside/`.
 * `.env` is written only after the token was read back from its new place. Never throws.
 */
export async function moveExecutorToken({
  envFile,
  env,
  keysDir,
  store,
  beforeWrite,
  write,
  warn = console.warn,
}: {
  envFile: string;
  /** The gateway's environment: the tokens that came from `.env` leave it too, so Disconnect is one. */
  env: Record<string, string | undefined>;
  keysDir: string;
  store: SavedExecutorStore;
  beforeWrite: () => void;
  write: (file: string, text: string) => Promise<void>;
  warn?: (line: string) => void;
}) {
  try {
    const text = await readText(envFile);
    const tokens = envTokens(text);
    if (!tokens.length) return;
    const file = path.join(keysDir, "executor.json");
    let saved = store.read();
    // One that is there and can't be read is the owner's to look at.
    if (!saved && existsSync(file)) return;
    const without = { ...env };
    for (const { key, token } of tokens) if (without[key]?.trim() === token) delete without[key];
    // One saved in the app stays; one that came from `.env` gives way to what is set there now.
    if (!saved || saved.fromEnv) {
      const now = executorConfigurationWith(saved, env, () => {}).profile;
      const value = now?.credential?.source === "environment" ? now.credential.value : null;
      if (now && value && tokens.some(({ token }) => token === value)) {
        const cloud = now.kind === "cloud";
        const full = executorEnvironment(saved, env);
        const next = parseSaved({
          backend: now.kind,
          organization: (cloud ? full.EXECUTOR_CLOUD_ORG : full.EXECUTOR_ORG)?.trim() ?? "",
          url: cloud ? null : full.EXECUTOR_URL?.trim(),
          token: value,
          fromEnv: true,
        });
        // The same Executor, at the same addresses, or it stays in `.env`.
        const after = next && executorConfigurationWith(next, without, () => {}).profile;
        if (!after || addresses(after) !== addresses(now))
          return warn("Executor: the token in .env couldn't be moved to the keys' folder, so it is read from .env.");
        await store.save(next);
        saved = parseSaved(JSON.parse(readPrivate(file) ?? "null"));
        if (saved?.token !== value) throw new Error("executor.json didn't read back the same");
      }
    }
    for (const { key, token } of tokens) {
      if (token === saved?.token) continue;
      beforeWrite();
      const aside = path.join(keysDir, "aside", `${key}-${tokenHash(token).slice(0, 8)}`);
      await fs.mkdir(path.dirname(aside), { recursive: true, mode: 0o700 });
      await replaceFile(aside, token + "\n", 0o600);
      warn(
        `[keys] ${key} in ${envFile} isn't the token Executor is used with${saved && !saved.fromEnv ? " (the one set in Settings › Connectors is)" : ""}, so it was kept in ${aside}.`,
      );
    }
    let next = text;
    for (const { key } of tokens) next = next.replace(envLine(key), "");
    await write(envFile, next);
    for (const key of ENV_TOKENS) if (env[key] !== undefined && without[key] === undefined) delete env[key];
    if (tokens.some(({ token }) => token === saved?.token))
      warn(`[keys] Moved Executor's token out of ${envFile}, into ${file}.`);
  } catch (error) {
    warn(`[keys] Couldn't move Executor's token out of .env: ${error instanceof Error ? error.message : error}`);
  }
}

/** Reads a file a bot can write: never through a link at it, nothing but a small file. */
async function readBotFile(file: string): Promise<string> {
  const handle = await fs
    .open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    .catch(() => null);
  if (!handle) return "";
  try {
    const stats = await handle.stat();
    return stats.isFile() && stats.size <= 1 << 20 ? await handle.readFile("utf8") : "";
  } catch {
    return "";
  } finally {
    await handle.close();
  }
}

const SCAN_AGAIN_MS = 10 * 60_000;

/** Finds the copies, and keeps what the owner said they revoked. */
export function createExecutorCopies({
  file,
  beforeWrite,
  envFile,
  bots,
  worktrees,
  inUse,
}: {
  /** In the keys' folder. */
  file: string;
  beforeWrite: () => void;
  envFile: string;
  /** The bots in the bots' folder: Kinbot never committed in the project another was made from. */
  bots: () => Promise<{ slug: string; dir: string }[]>;
  /** Those bots' worktrees. */
  worktrees: () => string[];
  /** The token Kinbot uses now, or "". (#306) With organizations, every one in use (each organization's Executor). */
  inUse: () => string | readonly string[];
}) {
  const used = () => {
    const now = inUse();
    return new Set((typeof now === "string" ? [now] : now).filter(Boolean));
  };
  type Scan = { bots: { slug: string; hashes: string[] }[]; worktrees: string[][] };
  let last: { at: number; scan: Promise<Scan> } | null = null;
  const look = async (): Promise<Scan> => {
    const found: Scan = { bots: [], worktrees: [] };
    for (const { slug, dir } of await bots()) {
      const hashes = await oldExecutorTokens(dir).catch((error) => {
        console.warn(`Executor: couldn't look for its old token in ${slug}'s history:`, error?.message ?? error);
        return [];
      });
      if (hashes.length) found.bots.push({ slug, hashes });
    }
    for (const dir of worktrees()) {
      const texts = await Promise.all(
        BOT_TOOL_FILES.map(async (name) => executorTokenIn(name, await readBotFile(path.join(dir, name)))),
      );
      const hashes = [...new Set(texts.filter((hash) => hash !== null))];
      if (hashes.length) found.worktrees.push(hashes);
    }
    return found;
  };
  const scan = () => {
    if (!last || Date.now() - last.at > SCAN_AGAIN_MS) last = { at: Date.now(), scan: look() };
    const mine = last;
    mine.scan.catch(() => {
      if (last === mine) last = null;
    });
    return mine.scan;
  };
  const readRevoked = async () => {
    try {
      const value = JSON.parse(readPrivate(file) ?? "{}") as { revoked?: unknown };
      return new Set(Array.isArray(value.revoked) ? value.revoked.filter((hash) => typeof hash === "string") : []);
    } catch {
      return new Set<string>();
    }
  };
  const environment = async () => {
    const current = used();
    return envTokens(await readText(envFile)).flatMap(({ token }) => (current.has(token) ? [] : [tokenHash(token)]));
  };
  return {
    async view(): Promise<ExecutorCopies> {
      const [found, revoked, env] = await Promise.all([scan(), readRevoked(), environment()]);
      const current = new Set([...used()].map(tokenHash));
      const matters = (hashes: string[]) => hashes.some((hash) => current.has(hash) || !revoked.has(hash));
      const listed = found.bots.filter((bot) => matters(bot.hashes));
      const trees = found.worktrees.filter(matters);
      const view = { bots: listed.map((bot) => bot.slug), worktrees: trees.length, env: matters(env) };
      return {
        found: view.bots.length > 0 || view.worktrees > 0 || view.env,
        inUse: [...listed.map((bot) => bot.hashes), ...trees].some((hashes) =>
          hashes.some((hash) => current.has(hash)),
        ),
        ...view,
      };
    },
    /** The owner revoked what is listed. The token in use isn't: it still works. */
    async revoked() {
      const [found, revoked, env] = await Promise.all([scan(), readRevoked(), environment()]);
      for (const hash of [...found.bots.flatMap((bot) => bot.hashes), ...found.worktrees.flat(), ...env])
        revoked.add(hash);
      for (const token of used()) revoked.delete(tokenHash(token));
      beforeWrite();
      await replaceFile(file, JSON.stringify({ revoked: [...revoked] }, null, 2) + "\n", 0o600);
    },
  };
}

export function createExecutorCopiesRoutes({
  copies,
  send,
  checkOrigin,
  requireJson,
}: {
  copies: ReturnType<typeof createExecutorCopies>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  requireJson: (req: IncomingMessage) => void;
}) {
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const revoke = url.pathname === "/api/executor/copies/revoked";
      if (url.pathname !== "/api/executor/copies" && !revoke) return false;
      if (req.method !== (revoke ? "POST" : "GET")) return false;
      if (revoke) {
        if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
        requireJson(req);
        await copies.revoked();
      }
      return (send(res, 200, await copies.view(), { "cache-control": "no-store" }), true);
    },
  };
}
