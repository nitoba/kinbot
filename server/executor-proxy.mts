// (#101) The gateway serves Executor's MCP to the bots, at `/mcp/executor`, the way it serves its own tools at `/mcp/bot`. A bot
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
import { Readable, Transform } from "node:stream";
import { unquietAll } from "../shared/prompt-words.mts";
import { executorMcpDefinition, type ExecutorElicitationMode, type ExecutorProfile } from "./executor-config.mts";
import type { Receipts, Watch } from "./receipts.mts";
import type { ToolGate } from "./tool-gate.mts";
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
/** The largest body a request to Executor carries, the bot's own or the gateway's (`executor_send_file`). */
export const MAX_BODY = 8 << 20;
/** How long Executor has to start answering (the answer itself may stream for as long as the chat runs). */
const HEADERS_TIMEOUT_MS = 30_000;
/** How long a bot has to send a request's body (#101 review: a body that never ends holds a slot and the old setup). */
const BODY_TIMEOUT_MS = 30_000;
/** Requests one bot may have open at once, streams included. */
const MAX_OPEN_PER_BOT = 16;
/** Kinbot's own requests for a bot, apart from the bot's: reads before a call of its (`ahead`), and what undoing takes. */
export const MAX_OWN = { ahead: 3, undo: 6 } as const;
type Lane = keyof typeof MAX_OWN;
/** Sessions remembered (`Mcp-Session-Id` → the bot that opened it); the oldest go first. */
const MAX_SESSIONS = 10_000;

export type ExecutorProxyDeps = {
  /** the sentence for a key Kinbot replaced, else null (`retired-tokens.mts`). */
  retired?: (token: string) => string | null;
  /** The bot a bearer belongs to (`resolveMcpAuth`). */
  resolveAuth: (token: string) => Promise<McpAuth | null>;
  /**
   * The bot's profile now (its organization's, #306), read again on every request: Disconnect and Replace token change it.
   */
  profile: (slug: string) => ExecutorProfile | null | undefined;
  /** Whether this bot gets Executor (Settings › Connectors lets a bot be left out). */
  allowed: (slug: string) => boolean;
  /** The bot's approval mode for Executor's own prompts. */
  approval: (slug: string) => Promise<ExecutorElicitationMode | undefined>;
  /**
   * (stage 2.11) Why this bot may not call Executor's tools now (it is answering a person whose role doesn't allow it), or null.
   * Asked for every request that calls a tool; listing them and the session's own messages go through.
   */
  guard?: (slug: string) => Promise<string | null>;
  /**
   * ("Acesso fino") What a bot limited tool by tool may send on (tool-gate.mts). Asked for the bot's own requests and the
   * gateway's alike, so there is one way to an app.
   */
  gate?: Pick<ToolGate, "limited" | "executor">;
  /** Takes down what the bots do (receipts.mts); it never stops a call. */
  receipts?: Pick<Receipts, "begin">;
  fetch?: typeof globalThis.fetch;
  /** Limits, for tests. */
  bodyTimeoutMs?: number;
  maxOpenPerBot?: number;
};

/** The same rule as `/mcp/bot`: local callers only; what came through the tunnel (it arrives from 127.0.0.1 too) is refused. */
export function localRequest(req: IncomingMessage): boolean {
  const viaTunnel =
    req.headers["cf-ray"] ||
    req.headers["cf-connecting-ip"] ||
    req.headers["x-forwarded-for"] ||
    req.headers["cf-access-jwt-assertion"];
  const remote = req.socket.remoteAddress ?? "";
  return !viaTunnel && (remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1");
}

/** The request's body, at most `MAX_BODY`, within `timeoutMs`; the read stops when `signal` aborts (a revoke). */
function readBody(req: IncomingMessage, signal: AbortSignal, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stop = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
    };
    const fail = (status: number) => {
      stop();
      reject(Object.assign(new Error("body"), { status }));
    };
    const onAbort = () => fail(503);
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) return fail(413);
      chunks.push(chunk);
    };
    const onEnd = () => {
      stop();
      resolve(Buffer.concat(chunks));
    };
    const onError = () => fail(400);
    const timer = setTimeout(() => fail(408), timeoutMs);
    if (signal.aborted) return fail(503);
    signal.addEventListener("abort", onAbort, { once: true });
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

/** The body without the marks a bot copied from its prompt (prompt-words.mts); the same bytes when it has none. */
function unmarked(body: Buffer): Buffer {
  try {
    const said = JSON.parse(body.toString("utf8"));
    const clean = unquietAll(said);
    return clean === said ? body : Buffer.from(JSON.stringify(clean));
  } catch {
    return body;
  }
}

const isToolCall = (one: unknown) =>
  Boolean(one && typeof one === "object" && (one as { method?: unknown }).method === "tools/call");
/**
 * Whether a request's body calls a tool: null when it doesn't; the call's id when it is one message, none for a batch. A body
 * that isn't JSON calls nothing here (Executor refuses it).
 */
function toolCallsIn(body: Buffer): { id?: unknown } | null {
  let message: unknown;
  try {
    message = JSON.parse(body.toString("utf8"));
  } catch {
    return null;
  }
  if (Array.isArray(message)) return message.some(isToolCall) ? {} : null;
  return isToolCall(message) ? { id: (message as { id?: unknown }).id ?? null } : null;
}

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });

/** With only Executor's own six tools listed (no router or one-per-app tools), which the gate knows how to read. */
function plainTools(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("tool_mode", "legacy");
  return parsed.href.replace(/\/$/, "");
}

/** Whether a request never reached the other side: nobody was listening there. */
const neverLeft = (error: unknown) =>
  ["ECONNREFUSED", "ConnectionRefused"].includes(
    String(((error as { cause?: { code?: unknown } }).cause ?? (error as { code?: unknown }))?.code),
  );

/** What reads an answer as it goes by: the gate, the receipt, both or neither. */
function both(gate: ((chunk: string, ended: boolean) => void) | undefined, receipt: Watch | null | undefined) {
  if (!receipt) return gate;
  return (chunk: string, ended: boolean) => {
    gate?.(chunk, ended);
    receipt.chunk(chunk);
    if (ended) receipt.over();
  };
}

/** Hands each chunk on as it comes, and tells `watch` of it. */
function watched(watch: (chunk: string, ended: boolean) => void): Transform {
  const decoder = new TextDecoder();
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      watch(decoder.decode(chunk, { stream: true }), false);
      done(null, chunk);
    },
    flush(done) {
      watch(decoder.decode(), true);
      done();
    },
  });
}

export function createExecutorProxy({
  resolveAuth,
  retired,
  profile,
  allowed,
  approval,
  guard,
  gate,
  receipts,
  fetch = globalThis.fetch,
  bodyTimeoutMs = BODY_TIMEOUT_MS,
  maxOpenPerBot = MAX_OPEN_PER_BOT,
}: ExecutorProxyDeps) {
  /** The requests open, by bot, from the moment the bearer is checked: a change in the setup cuts them, a body still uploading too. */
  const open = new Map<AbortController, string>();
  /**
   * Bumped by every revoke (all bots, or one): a request reads the setup (profile, list, token) only once its body is in, and
   * goes on only if no revoke happened since it was let in (#101 review: Disconnect during an upload sent the old token).
   */
  let generation = 0;
  const botGenerations = new Map<string, number>();
  const generationOf = (slug: string) => `${generation}:${botGenerations.get(slug) ?? 0}`;
  /**
   * `Mcp-Session-Id` → the bot Executor issued it to (its answer to that bot's request, a success): any other request with it, and
   * one with an id this map doesn't hold (Kinbot restarted, a revoke forgot it, another bot's guess), gets a 404, so the client
   * starts a new session as MCP says (#101 review, round 2: an unknown id used to be bound to the first bot that sent it).
   */
  const sessions = new Map<string, string>();
  const bindSession = (id: string, slug: string) => {
    sessions.delete(id);
    sessions.set(id, slug);
    if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
  };
  /** Which of them are Kinbot's own: they never count as the bot's. */
  const lanes = new WeakMap<AbortController, Lane>();
  const openFor = (slug: string, lane?: Lane) =>
    [...open].filter(([one, owner]) => owner === slug && lanes.get(one) === lane).length;
  /** Told every revoke (all bots: undefined, or one bot's), after its requests were cut: what is kept for them goes too. */
  const revoked = new Set<(slug?: string) => void>();

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const sendJson = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      if (res.headersSent) return void res.destroy();
      res.writeHead(status, {
        "content-type": "application/json",
        "cache-control": "no-store",
        ...headers,
      });
      res.end(JSON.stringify(body));
    };
    if (!localRequest(req))
      return sendJson(403, {
        error: "The Executor tool server only accepts local requests.",
      });
    const raw = /^Bearer\s+(.+)$/iu.exec(String(req.headers.authorization ?? ""))?.[1]?.trim();
    const auth = raw ? await resolveAuth(raw).catch(() => null) : null;
    if (!auth)
      return sendJson(401, { error: (raw && retired?.(raw)) || "unauthorized" }, { "www-authenticate": "Bearer" });
    if (!["POST", "GET", "DELETE"].includes(req.method ?? ""))
      return sendJson(405, { error: "Method not allowed" }, { allow: "POST, GET, DELETE" });
    const slug = auth.botSlug;
    if (!allowed(slug)) return sendJson(403, { error: "This bot doesn't have Executor." });
    const sessionId = typeof req.headers["mcp-session-id"] === "string" ? req.headers["mcp-session-id"] : undefined;
    if (sessionId !== undefined && sessions.get(sessionId) !== slug)
      return sendJson(404, { error: "Unknown session." });
    if (openFor(slug) >= maxOpenPerBot)
      return sendJson(429, { error: "Too many Executor requests open for this bot." }, { "retry-after": "1" });

    // Registered before the body is read, so a revoke during the upload cuts it too.
    const controller = new AbortController();
    open.set(controller, slug);
    const admitted = generationOf(slug);
    const release = () => open.delete(controller);
    res.on("close", () => {
      controller.abort();
      release();
    });

    let body: Buffer | undefined;
    if (req.method === "POST") {
      try {
        body = unmarked(await readBody(req, controller.signal, bodyTimeoutMs));
      } catch (error) {
        release();
        const status = (error as { status?: number }).status ?? 400;
        const message =
          status === 413
            ? "Request body too large."
            : status === 408
              ? "The request body took too long."
              : status === 503
                ? "Executor's setup changed."
                : "Bad request body.";
        return sendJson(status, { error: message }, { connection: "close" });
      }
    }
    // (stage 2.11) A tool call in a person's turn needs their role to allow a connector's account.
    const calls = guard && body ? toolCallsIn(body) : null;
    if (calls) {
      const refused = await guard!(slug).catch(() => "Kinbot couldn't check whose message you are answering.");
      if (refused) {
        release();
        // One call answers as MCP does (a tool result that is an error), so the bot reads why; a batch is refused whole.
        return calls.id !== undefined
          ? sendJson(200, {
              jsonrpc: "2.0",
              id: calls.id,
              result: { content: [{ type: "text", text: refused }], isError: true },
            })
          : sendJson(403, { error: refused });
      }
    }
    // ("Acesso fino") The bot's own level, tool by tool. A call that asks a person is held here for the answer.
    let limited = false;
    let watch: ((chunk: string, ended: boolean) => void) | undefined;
    let yes: ReadonlySet<string> | undefined;
    if (gate) {
      limited = await gate.limited(slug).catch(() => true);
      if (limited && body) {
        const verdict = await gate
          .executor(slug, body, controller.signal)
          .catch(() => ({ status: 503, reply: { error: "Kinbot couldn't check this call." } }));
        if ("reply" in verdict) {
          release();
          return sendJson(verdict.status, verdict.reply);
        }
        body = verdict.body;
        ({ watch, yes } = verdict);
        // Whose turn it is may have changed while a person was deciding.
        const late = calls && guard ? await guard(slug).catch(() => "Kinbot couldn't check that again.") : null;
        if (late) {
          release();
          return sendJson(403, { error: late });
        }
      }
    }
    // The setup as it is now that the body is in: a revoke since the request was let in, or a bot taken off the list, refuses it.
    if (controller.signal.aborted || generationOf(slug) !== admitted) {
      release();
      return sendJson(503, { error: "Executor's setup changed." });
    }
    if (!allowed(slug)) {
      release();
      return sendJson(403, { error: "This bot doesn't have Executor." });
    }
    let target: ReturnType<typeof executorMcpDefinition>;
    try {
      target = executorMcpDefinition(profile(slug), {
        elicitationMode: await approval(slug),
      });
    } catch {
      target = null;
    }
    if (!target || controller.signal.aborted || generationOf(slug) !== admitted) {
      release();
      return sendJson(503, { error: "Executor isn't connected." });
    }
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST) {
      const value = req.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    Object.assign(headers, target.headers);

    const receipt = body ? await receipts?.begin(slug, body, { approved: yes }) : null;
    if (controller.signal.aborted || generationOf(slug) !== admitted) {
      receipt?.cancel();
      release();
      return sendJson(503, { error: "Executor's setup changed." });
    }
    res.on("close", () => receipt?.over());

    const headersTimer = setTimeout(() => controller.abort(), HEADERS_TIMEOUT_MS);
    let upstream: Response;
    try {
      upstream = await fetch(limited ? plainTools(target.url) : target.url, {
        method: req.method,
        headers,
        body: body ? new Uint8Array(body) : undefined,
        signal: controller.signal,
        redirect: "manual",
      });
    } catch (error) {
      clearTimeout(headersTimer);
      if (neverLeft(error)) receipt?.cancel();
      release();
      return sendJson(502, { error: "Executor didn't answer." });
    }
    clearTimeout(headersTimer);
    receipt?.status(upstream.status);
    // A redirect would carry the credential to wherever it points; a 401 means Kinbot's token, which is not the bot's to act on (and `www-authenticate` would send its client to Executor's sign-in).
    if (upstream.status >= 300 && upstream.status < 400) {
      controller.abort();
      release();
      return sendJson(502, { error: "Executor answered with a redirect." });
    }
    if (upstream.status === 401) {
      controller.abort();
      release();
      return sendJson(502, {
        error: "Executor rejected Kinbot's token. Connect Executor again in Settings.",
      });
    }
    const issued = upstream.headers.get("mcp-session-id");
    if (issued !== null && (sessions.get(issued) ?? slug) !== slug) {
      // Executor gave this bot a session another bot holds: never hand it over.
      controller.abort();
      release();
      return sendJson(502, {
        error: "Executor answered with another bot's session.",
      });
    }
    if (upstream.ok && issued !== null) bindSession(issued, slug);
    else if (upstream.ok && sessionId !== undefined && req.method !== "DELETE") bindSession(sessionId, slug); // most recent last
    if (req.method === "DELETE" && sessionId !== undefined && upstream.ok) sessions.delete(sessionId);
    const out: Record<string, string> = {};
    for (const name of FORWARDED_RESPONSE) {
      const value = upstream.headers.get(name);
      if (value !== null) out[name] = value;
    }
    res.writeHead(upstream.status, out);
    if (!upstream.body || req.method === "DELETE" || upstream.status === 204 || upstream.status === 202) {
      release();
      controller.abort();
      return void res.end();
    }
    const stream = Readable.fromWeb(upstream.body as never);
    stream.on("error", () => res.destroy());
    stream.on("close", release);
    const told = both(watch, receipt);
    (told ? stream.pipe(watched(told)) : stream).pipe(res);
  }

  /** Cuts the requests of the bots `which` picks, and turns away the ones they have reading a body. */
  function cut(which: (slug: string) => boolean): number {
    let count = 0;
    for (const [controller, owner] of open) {
      if (!which(owner)) continue;
      controller.abort();
      open.delete(controller);
      count++;
    }
    return count;
  }

  /**
   * Cuts every request to Executor open (all bots: Disconnect, Replace token; or one bot's: its token rotated, the bot removed), a
   * body still uploading included, and forgets the sessions they opened.
   */
  function revoke(slug?: string): number {
    let count: number;
    if (slug === undefined) {
      generation++;
      sessions.clear();
      count = cut(() => true);
    } else {
      botGenerations.set(slug, (botGenerations.get(slug) ?? 0) + 1);
      for (const [id, owner] of sessions) if (owner === slug) sessions.delete(id);
      count = cut((owner) => owner === slug);
    }
    for (const listener of revoked) {
      try {
        listener(slug);
      } catch {
        /* one listener's failure never stops a revoke */
      }
    }
    return count;
  }

  /**
   * (#338) A request the gateway itself makes to Executor for a bot (`executor_send_file`), under the same rules as the bot's own:
   * the bot on the list, its open-request limit, Executor's token and the bot's approval mode added here, and cut by the same
   * revokes. `fallback` is the approval mode when the bot's is unset (the tool asks). `timeoutMs` is how long Executor has to start
   * answering, the body's upload included (30 s when left out): a call carrying a file gives it the upload's time on top. The caller
   * reads the answer and calls `done`.
   */
  async function request(
    slug: string,
    {
      method = "POST",
      headers: given = {},
      body,
      fallback,
      timeoutMs = HEADERS_TIMEOUT_MS,
      asBot = true,
      gated = true,
      lane,
      signal,
    }: {
      method?: string;
      headers?: Record<string, string>;
      body?: string;
      fallback?: ExecutorElicitationMode;
      timeoutMs?: number;
      /** The bot asked for it (a file to send): what it does goes in its receipt. Not what Kinbot looks up by itself. */
      asBot?: boolean;
      /** Not held by the bot's levels here: whoever asks has checked them, and a person pressed for what it changes (receipt-undo.mts). */
      gated?: boolean;
      /** Whose places it takes; the bot's when left out. */
      lane?: Lane;
      /** Gives it up, its answer too. */
      signal?: AbortSignal;
    },
  ): Promise<{ response: Response; done: () => void }> {
    if (!allowed(slug)) throw refuse(403, "This bot doesn't have Executor.");
    if (body !== undefined && Buffer.byteLength(body) > MAX_BODY) throw refuse(413, "Request body too large.");
    if (openFor(slug, lane) >= (lane ? MAX_OWN[lane] : maxOpenPerBot))
      throw refuse(429, "Too many Executor requests open for this bot.");
    if (signal?.aborted) throw refuse(499, "Given up.");
    const controller = new AbortController();
    if (lane) lanes.set(controller, lane);
    open.set(controller, slug);
    const giveUp = () => done();
    signal?.addEventListener("abort", giveUp, { once: true });
    const admitted = generationOf(slug);
    let receipt: Watch | null | undefined;
    const done = () => {
      signal?.removeEventListener("abort", giveUp);
      controller.abort();
      open.delete(controller);
      receipt?.over();
    };
    let limited = false;
    let watch: ((chunk: string, ended: boolean) => void) | undefined;
    let yes: ReadonlySet<string> | undefined;
    if (!gated) limited = true;
    else if (gate) {
      limited = await gate.limited(slug).catch(() => true);
      if (limited && body !== undefined) {
        const verdict = await gate.executor(slug, Buffer.from(body), controller.signal);
        if ("reply" in verdict) {
          done();
          return {
            response: new Response(JSON.stringify(verdict.reply), {
              status: verdict.status,
              headers: { "content-type": "application/json" },
            }),
            done: () => {},
          };
        }
        body = verdict.body.toString("utf8");
        ({ watch, yes } = verdict);
      }
    }
    let target: ReturnType<typeof executorMcpDefinition>;
    try {
      target = executorMcpDefinition(profile(slug), {
        elicitationMode: (await approval(slug)) ?? fallback,
      });
    } catch {
      target = null;
    }
    if (!target || controller.signal.aborted || generationOf(slug) !== admitted) {
      done();
      throw refuse(503, "Executor isn't connected.");
    }
    if (asBot && body !== undefined) receipt = await receipts?.begin(slug, body, { approved: yes });
    if (controller.signal.aborted || generationOf(slug) !== admitted) {
      receipt?.cancel();
      done();
      throw refuse(503, "Executor isn't connected.");
    }
    const headersTimer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await fetch(limited ? plainTools(target.url) : target.url, {
        method,
        headers: { ...given, ...target.headers },
        body,
        signal: controller.signal,
        redirect: "manual",
      });
    } catch (error) {
      if (neverLeft(error)) receipt?.cancel();
      done();
      // The body may have reached Executor before it stopped answering: a caller that wrote says so, never "try again".
      throw Object.assign(refuse(502, "Executor didn't answer."), {
        unanswered: true,
      });
    } finally {
      clearTimeout(headersTimer);
    }
    receipt?.status(response.status);
    if (response.status >= 300 && response.status < 400) {
      done();
      throw refuse(502, "Executor answered with a redirect.");
    }
    if (response.status === 401) {
      done();
      throw refuse(502, "Executor rejected Kinbot's token. Connect Executor again in Settings.");
    }
    const note = both(watch, receipt);
    if (note && response.body) {
      const decoder = new TextDecoder();
      const tap = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          note(decoder.decode(chunk, { stream: true }), false);
          out.enqueue(chunk);
        },
        flush() {
          note(decoder.decode(), true);
        },
      });
      const { status, headers } = response;
      response = new Response(response.body.pipeThrough(tap), { status, headers });
    }
    return { response, done };
  }

  return {
    handle,
    request,
    /** Changes with every revoke that reaches this bot: what was opened under an older one is not used again. */
    generation: generationOf,
    revoke,
    /** Calls `listener` after every revoke (`undefined`: all bots); returns the call that stops it. */
    onRevoke(listener: (slug?: string) => void): () => void {
      revoked.add(listener);
      return () => void revoked.delete(listener);
    },
    /** Cuts only the bots that lost Executor (`allowed` says no now): a change in the list leaves the others' chats alone. */
    revokeDenied(): number {
      let count = 0;
      for (const slug of new Set([...open.values()].filter((owner) => !allowed(owner)))) count += revoke(slug);
      return count;
    },
    /** How many requests are open (tests). */
    inFlight: () => open.size,
  };
}
export type ExecutorProxy = ReturnType<typeof createExecutorProxy>;
