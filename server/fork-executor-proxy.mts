// fork (#101): the gateway serves Executor's MCP to the bots, at `/mcp/executor`, the way it serves its own tools at `/mcp/bot`. A bot
// holds only its own token and the gateway's address; the gateway adds the real Executor token (and Cloud's organization header) on
// the way out, so no bot file, bridge config or T3 setting holds it, Disconnect and Replace token reach a chat that is running
// without a restart, and a bot's token is revoked alone (it is the bot's workspace token: `workspaceToken`).
//
// What passes through: MCP's streamable HTTP is one POST per message (the answer is JSON or an SSE stream), an optional GET for the
// server's own stream and a DELETE to end a session, with `Mcp-Session-Id` tying them together. Executor's approval prompts
// (`elicitation/create`, asked by the server in an SSE stream) and the client's answer (a POST) cross this proxy unchanged, so they
// work as they did when the bot talked to Executor itself. What the gateway decides for the bot, not the bot: the upstream address
// (never taken from the request), the credential, and `elicitation_mode` (the bot's own approval mode, applied on every request).
// Nothing is logged here and no upstream message is repeated: an answer that carried the token must not reach a bot or a log.
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { executorMcpDefinition, type ExecutorElicitationMode, type ExecutorProfile } from "./executor-config.mts";
import type { McpAuth } from "./vault-mcp.mts";

/** What a client may send on to Executor: the protocol's own headers and the content negotiation. Nothing else crosses. */
const FORWARDED_REQUEST = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version", "last-event-id"];
/** What comes back to the client. Not `www-authenticate`: it would point the bot's client at Executor's own sign-in. */
const FORWARDED_RESPONSE = [
  "content-type",
  "cache-control",
  "mcp-session-id",
  "mcp-protocol-version",
  "retry-after",
  "allow",
];
const MAX_BODY = 8 << 20;
/** How long Executor has to start answering (the answer itself may stream for as long as the chat runs). */
const HEADERS_TIMEOUT_MS = 30_000;

export type ExecutorProxyDeps = {
  /** The bot a bearer belongs to (`resolveMcpAuth`). */
  resolveAuth: (token: string) => Promise<McpAuth | null>;
  /** The profile in use now, read again on every request: Disconnect and Replace token change it. */
  profile: () => ExecutorProfile | null | undefined;
  /** Whether this bot gets Executor (Settings › Connectors lets a bot be left out). */
  allowed: (slug: string) => boolean;
  /** The bot's approval mode for Executor's own prompts. */
  approval: (slug: string) => Promise<ExecutorElicitationMode | undefined>;
  fetch?: typeof globalThis.fetch;
};

/** The same rule as `/mcp/bot`: local callers only; what came through the tunnel (it arrives from 127.0.0.1 too) is refused. */
function localRequest(req: IncomingMessage): boolean {
  const viaTunnel =
    req.headers["cf-ray"] ||
    req.headers["cf-connecting-ip"] ||
    req.headers["x-forwarded-for"] ||
    req.headers["cf-access-jwt-assertion"];
  const remote = req.socket.remoteAddress ?? "";
  return !viaTunnel && (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1");
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export function createExecutorProxy({
  resolveAuth,
  profile,
  allowed,
  approval,
  fetch = globalThis.fetch,
}: ExecutorProxyDeps) {
  /** The upstream requests in flight, by bot, so a change in the setup can cut them. */
  const open = new Map<AbortController, string>();

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const sendJson = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers });
      res.end(JSON.stringify(body));
    };
    if (!localRequest(req)) return sendJson(403, { error: "The Executor tool server only accepts local requests." });
    const raw = /^Bearer\s+(.+)$/iu.exec(String(req.headers.authorization ?? ""))?.[1]?.trim();
    const auth = raw ? await resolveAuth(raw).catch(() => null) : null;
    if (!auth) return sendJson(401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
    // The shared bearer names no bot, so there is no approval mode or list to apply: only a bot's own token.
    if (!auth.botSlug) return sendJson(403, { error: "Executor needs a bot's own token." });
    if (!["POST", "GET", "DELETE"].includes(req.method ?? ""))
      return sendJson(405, { error: "Method not allowed" }, { allow: "POST, GET, DELETE" });
    const slug = auth.botSlug;
    if (!allowed(slug)) return sendJson(403, { error: "This bot doesn't have Executor." });

    let target: ReturnType<typeof executorMcpDefinition>;
    try {
      target = executorMcpDefinition(profile(), { elicitationMode: await approval(slug) });
    } catch {
      target = null;
    }
    if (!target) return sendJson(503, { error: "Executor isn't connected." });

    let body: Buffer | undefined;
    if (req.method === "POST") {
      try {
        body = await readBody(req);
      } catch (error) {
        return sendJson((error as { status?: number }).status === 413 ? 413 : 400, { error: "Bad request body." });
      }
    }
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    Object.assign(headers, target.headers);

    const controller = new AbortController();
    open.set(controller, slug);
    const headersTimer = setTimeout(() => controller.abort(), HEADERS_TIMEOUT_MS);
    res.on("close", () => controller.abort());
    let upstream: Response;
    try {
      upstream = await fetch(target.url, {
        method: req.method,
        headers,
        body: body ? new Uint8Array(body) : undefined,
        signal: controller.signal,
        redirect: "manual",
      });
    } catch {
      clearTimeout(headersTimer);
      open.delete(controller);
      return sendJson(502, { error: "Executor didn't answer." });
    }
    clearTimeout(headersTimer);
    // A redirect would carry the credential to wherever it points; a 401 means Kinbot's token, which is not the bot's to act on (and `www-authenticate` would send its client to Executor's sign-in).
    if (upstream.status >= 300 && upstream.status < 400) {
      controller.abort();
      open.delete(controller);
      return sendJson(502, { error: "Executor answered with a redirect." });
    }
    if (upstream.status === 401) {
      controller.abort();
      open.delete(controller);
      return sendJson(502, { error: "Executor rejected Kinbot's token. Connect Executor again in Settings." });
    }
    const out: Record<string, string> = {};
    for (const name of FORWARDED_RESPONSE) {
      const value = upstream.headers.get(name);
      if (value !== null) out[name] = value;
    }
    res.writeHead(upstream.status, out);
    if (!upstream.body || req.method === "DELETE" || upstream.status === 204 || upstream.status === 202) {
      open.delete(controller);
      controller.abort();
      return void res.end();
    }
    const stream = Readable.fromWeb(upstream.body as never);
    stream.on("error", () => res.destroy());
    stream.on("close", () => open.delete(controller));
    stream.pipe(res);
  }

  return {
    handle,
    /** Cuts every request to Executor in flight (all of them, or one bot's): Disconnect, Replace token, a bot left out. */
    revoke(slug?: string): number {
      let cut = 0;
      for (const [controller, owner] of open) {
        if (slug !== undefined && owner !== slug) continue;
        controller.abort();
        open.delete(controller);
        cut++;
      }
      return cut;
    },
    /** How many requests are in flight (tests). */
    inFlight: () => open.size,
  };
}
export type ExecutorProxy = ReturnType<typeof createExecutorProxy>;
