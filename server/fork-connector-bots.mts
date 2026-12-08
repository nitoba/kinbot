// fork: which bots get which connector (issue #82, part 2: "a clear per-bot choice for each connector").
//
// An MCP server's choice is T3's own, the per-project switch Kinbot already edits (docs/mcp.md): T3 enforces it when a session
// starts. Executor's is Kinbot's: the Executor server is written into a bot's tool config by the gateway, so the gateway decides
// there. Executor can't narrow one connection to some of its apps for a personal access token (its scoped connections refuse
// one: executor.sh/docs/mcp, "Limits"), so the choice is per bot, for Executor as a whole: every app it connects, or none.
//
// It is kept as a list of the bots that do NOT get it, so a bot made later gets every connector ("New bots get connectors set to
// All bots"). The file is in the keys' folder (mode 600, checked before each write), where no bot can edit its own access.
//   GET /api/connectors/bots                 -> { executor: { except: string[] }, codex: { unresolved: { name, command }[] } }
//                                            `unresolved` are command servers whose command the gateway can't find, so Codex bots
//                                            don't get them: the page says "Not in Codex" for those, the one real exception
//   PUT /api/connectors/executor-bots        { except: string[] } -> the same; every bot's tool config is written again
import { lstatSync, promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readPrivate } from "./fork-executor-saved.mts";
import { replaceFile } from "./fork-safe-write.mts";

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;

export type ConnectorBots = { executor: { except: string[] } };

export function parseConnectorBots(raw: unknown): ConnectorBots {
  const executor = raw && typeof raw === "object" ? (raw as { executor?: unknown }).executor : undefined;
  const except = executor && typeof executor === "object" ? (executor as { except?: unknown }).except : undefined;
  const list = Array.isArray(except)
    ? [...new Set(except.filter((slug): slug is string => typeof slug === "string" && SLUG.test(slug)))]
    : [];
  return { executor: { except: list.toSorted() } };
}

/** The file's state: absent (nobody chose yet), readable, or there but refused (a link, not private, not ours, broken). */
function readState(file: string): { kind: "missing" } | { kind: "ok"; value: ConnectorBots } | { kind: "refused" } {
  const text = readPrivate(file);
  if (text === null) return lstatSync(file, { throwIfNoEntry: false }) ? { kind: "refused" } : { kind: "missing" };
  try {
    return { kind: "ok", value: parseConnectorBots(JSON.parse(text)) };
  } catch {
    return { kind: "refused" };
  }
}

/**
 * The per-bot list never fails open: when the file is there but refused (mode 644, a link, broken), the last list read is kept,
 * and with none known nobody gets Executor (`denied`) until the file is fixed or a new choice is saved. Only a file that is not
 * there at all means "every bot gets every connector".
 */
export function createConnectorBotsStore(
  file: string,
  { beforeWrite, warn = console.warn }: { beforeWrite?: () => void; warn?: (message: string) => void } = {},
) {
  let lastKnown: ConnectorBots | undefined;
  let denied = false;
  let warned = false;
  const read = (): ConnectorBots & { denied: boolean } => {
    const state = readState(file);
    if (state.kind === "ok") {
      lastKnown = state.value;
      denied = warned = false;
    } else if (state.kind === "missing") {
      lastKnown = parseConnectorBots(null);
      denied = warned = false;
    } else {
      denied = !lastKnown;
      if (!warned) {
        warned = true;
        warn(
          lastKnown
            ? "Connectors: the per-bot choice file is not a private file of yours, so the last list is kept."
            : "Connectors: the per-bot choice file is not a private file of yours, so no bot gets Executor until it is fixed.",
        );
      }
    }
    return { ...(lastKnown ?? parseConnectorBots(null)), denied };
  };
  // One change at a time: read, change, write, so two saves can't undo each other.
  let queue: Promise<unknown> = Promise.resolve();
  const locked = <T,>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  };
  const write = async (next: ConnectorBots) => {
    beforeWrite?.();
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
    lastKnown = next;
    denied = warned = false;
    return next;
  };
  return {
    read,
    /** Whether the bot's tool config carries Executor. */
    executorFor(slug: string) {
      const now = read();
      return !now.denied && !now.executor.except.includes(slug);
    },
    setExecutorExcept: (except: string[]) => locked(() => write(parseConnectorBots({ executor: { except } }))),
    /** A bot that was deleted takes its entry with it. A refused file is left alone: it can't be changed from a guess. */
    forget: (slug: string) =>
      locked(async () => {
        const now = read();
        if (now.denied || !now.executor.except.includes(slug)) return;
        await write({ executor: { except: now.executor.except.filter((entry) => entry !== slug) } });
      }),
    clear: () =>
      locked(async () => {
        beforeWrite?.();
        await fs.rm(file, { force: true });
        lastKnown = parseConnectorBots(null);
        denied = warned = false;
      }),
  };
}
export type ConnectorBotsStore = ReturnType<typeof createConnectorBotsStore>;

export function createConnectorBotsRoutes({
  store,
  codexUnresolved = async () => [],
  changed,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  store: ConnectorBotsStore;
  codexUnresolved?: () => Promise<{ name: string; command: string }[]>;
  /** Told after the choice changed: every bot's tool config is written again. */
  changed: () => void | Promise<void>;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname === "/api/connectors/bots" && req.method === "GET") {
        const unresolved = await codexUnresolved().catch(() => []);
        return (send(res, 200, { ...store.read(), codex: { unresolved } }, noStore), true);
      }
      if (url.pathname !== "/api/connectors/executor-bots" || req.method !== "PUT") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const body = await readBody(req);
      if (
        !body ||
        !Array.isArray(body.except) ||
        body.except.some((slug: unknown) => typeof slug !== "string" || !SLUG.test(slug))
      )
        return (send(res, 400, { error: "Send the bots that don't get it as except: [slug]." }), true);
      const saved = await store.setExecutorExcept(body.except);
      await changed();
      return (send(res, 200, saved, noStore), true);
    },
  };
}
