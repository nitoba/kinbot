// T3 Code's own tools, for the bots Kinbot isolates, at `/mcp/t3` (docs/design/ISOLATION.md, "As ferramentas do T3"). A bot's
// session gets this address and a bearer of its own; T3's address and bearer for it come from the relay outside the sandbox
// (`t3-tools-relay.mts`) and stay in this process's memory. What passes is what `t3-tools-rules.mts` lets through, for that bot.
//   POST /mcp/t3/session   the relay opens a session, or says one is still there (its key only)
//   POST /mcp/t3/whose     the wrapper asks whose a conversation is, before its session starts (the relay's key only)
//   *    /mcp/t3           the session's T3 tools
//   *    /mcp/t3/up/<name> one of the owner's MCP servers T3 serves that session itself: in a person's turn, as Executor's (`upGuard`)
// A refusal is logged with the bot and the tool, never what was asked.
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Transform } from "node:stream";
import { unquietAll } from "../shared/prompt-words.mts";
import { linkSecret, privateTemp, secretNames } from "./own-files.mts";
import { bearerToken, tokenMatches } from "./bot-token.mts";
import { localRequest } from "./executor-proxy.mts";
import type { T3Ownership, ToolsBot } from "./t3-tools-owner.mts";
import { wholePage } from "./t3-tools-page.mts";
import type { RelaySession } from "./t3-tools-relay.mts";
import type { GuestReader } from "./guest-reads.mts";
import type { GuestTurn } from "./guest-turn-tools.mts";
import type { ToolFacts } from "../shared/tool-access.mts";
import type { Receipts, Watch } from "./receipts.mts";
import {
  checkT3Call,
  filterT3Tools,
  forPerson,
  quietPrompts,
  t3Refusal,
  t3ResultFilter,
  type T3ToolContext,
} from "./t3-tools-rules.mts";

const MAX_BODY = 8 << 20;
/** The most of a list this reads to filter it. */
const MAX_LIST = 32 << 20;
/** Requests one session may have open at once, streams included. */
const MAX_OPEN = 32;
/** A session the relay stopped speaking for is gone: it says so every 15 s. */
const GONE_MS = 60_000;
const MAX_SESSIONS = 2_000;
/** The most of a page T3 takes in the call itself, with room to spare, and how long one in a file is kept. */
const MAX_INLINE = 500_000;
const PAGE_MS = 120_000;
/** Not `last-event-id`: what T3 would send again is an answer of any call, with no telling which, and so unfiltered. */
const FORWARDED_REQUEST = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version"];
const FORWARDED_RESPONSE = [
  "content-type",
  "cache-control",
  "mcp-session-id",
  "mcp-protocol-version",
  "retry-after",
  "allow",
];
/**
 * The MCP messages a client may send on; a call to a tool is checked besides. Not `server/discover`, which starts the newer protocol
 * (its requests repeat the call in headers of their own): without an answer to it, a client speaks the one with `initialize`.
 */
const METHODS = new Set(["initialize", "ping", "logging/setLevel", "tools/list", "tools/call"]);
/** What a session may ask of one of the owner's servers whoever it works for: to start, and what there is. The rest uses the account behind it. */
const UP_OPEN = new Set([...METHODS, "resources/list", "resources/templates/list", "prompts/list"]);
UP_OPEN.delete("tools/call");
/** Kinbot's own servers, where T3 hands them out: the gateway checks each call to them where it lands. */
const OWN_UP = new Set(["bot", "executor"]);
type UpMessage = { id?: unknown; method?: unknown };
const usesAccount = (one: UpMessage | null) =>
  typeof one?.method === "string" && !UP_OPEN.has(one.method) && !one.method.startsWith("notifications/");
const DOWN = "Kinbot isn't ready to pass on T3's tools. Carry on without them, or try again in a few seconds.";

type Session = {
  bot: ToolsBot;
  cwd: string;
  /** The session's conversation, as the wrapper outside the sandbox gave it: never the bot's to say. */
  threadId: string;
  endpoint: URL;
  authorization: string;
  up: Set<string>;
  /** The thread's part of `bot-sessions/threads`, where the session reads what `request_secret` left it. */
  view: string;
  seen: number;
  open: number;
};

/** T3's address for a session: on this machine, over plain http. */
function loopback(value: unknown): URL | null {
  try {
    const url = new URL(String(value));
    return url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

function read(stream: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) return reject(Object.assign(new Error("too large"), { status: 413 }));
      chunks.push(chunk);
    });
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
    stream.on("close", () => reject(new Error("closed")));
  });
}

/** `body` (JSON, or the events of a stream) with each JSON-RPC result in it passed through `change`. */
async function changeResults(body: string, contentType: string, change: (result: unknown) => unknown): Promise<string> {
  const one = async (text: string) => {
    const message = JSON.parse(text);
    if (message && typeof message === "object" && "result" in message) message.result = await change(message.result);
    return JSON.stringify(message);
  };
  if (!contentType.includes("text/event-stream")) return one(body);
  const events: string[] = [];
  for (const event of body.split(/\r?\n\r?\n/)) {
    const lines = event.split(/\r?\n/);
    const data = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice(5).replace(/^ /, ""));
    if (!data.some((line) => line.trim())) continue;
    const rest = lines.filter((line) => /^(event|id|retry):/.test(line));
    events.push([...rest, `data: ${await one(data.join("\n"))}`].join("\n") + "\n\n");
  }
  return events.join("");
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  if (res.headersSent) return void res.destroy();
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

const ROUTINE_CALLS = new Set(["schedule_task", "delete_scheduled_task", "run_scheduled_task_now"]);
/** Whether a tool call makes, changes or deletes a routine; null for anything else. Only the ids are read, never its words. */
export function routineChange(
  name: string,
  args: Record<string, unknown>,
): { change: "created" | "changed" | "deleted"; enabled: boolean | null } | null {
  const enabled = typeof args.enabled === "boolean" ? args.enabled : null;
  if (name === "schedule_task")
    return { change: typeof args.scheduledTaskId === "string" ? "changed" : "created", enabled };
  return name === "delete_scheduled_task" ? { change: "deleted", enabled: null } : null;
}

/** Hands each piece of an answer on as it comes, and says it to `told` too. */
function tapOf(told: (text: string) => void): Transform {
  const decoder = new TextDecoder();
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      told(decoder.decode(chunk, { stream: true }));
      done(null, chunk);
    },
  });
}

/** The page after this one of a list, when there is one. */
const nextOf = (result: unknown) => {
  const next = (result as { nextCursor?: unknown } | null)?.nextCursor;
  return typeof next === "string" ? next : undefined;
};
/** What an MCP server's `tools/list` result names. */
const toolsOf = (result: unknown): ToolFacts[] =>
  (((result as { tools?: unknown } | null)?.tools ?? []) as ToolFacts[]).filter(
    (tool) => typeof tool?.name === "string",
  );

export function createT3ToolsProxy({
  secret,
  ownership,
  files,
  working = async () => [],
  guard,
  upGuard,
  upGate,
  receipts,
  reader,
  boundTo = async () => undefined,
  routineChanged,
  routineCall,
  ownersAlone,
  log = (line: string) => console.warn(line),
  now = Date.now,
}: {
  /**
   * Whether a bot's conversation is the owner's alone (`people-lock.mts`). Without it, or when it can't be told, it counts as people's.
   * `key`: what the session will show to say it is that conversation (`own-memory.mts`), kept only when it is. `"common"`: the owner's
   * alone, and one where the bot is known to have only what everybody may hear, so it is given no key and says nothing of one.
   */
  ownersAlone?: (slug: string, threadId: string, key: string | null) => Promise<boolean | "common">;
  /** (stage 4) A bot made, changed or deleted a routine of its own (T3 said it did), for the action log. */
  routineChanged?: (slug: string, change: "created" | "changed" | "deleted", enabled: boolean | null) => void;
  /**
   * (stage 4) A routine tool is about to be called: whose the routine will be is recorded (`routine-authors.mts`). Why it can't
   * run, what to do with T3's answer, or null.
   */
  routineCall?: (
    slug: string,
    name: string,
    args: Record<string, unknown>,
    turns: readonly GuestTurn[],
  ) => Promise<{ refused: string } | { answered: (result: unknown) => Promise<void> } | null>;
  /** The relay's key, which only it and the gateway know. */
  secret: string;
  ownership: Pick<T3Ownership, "botOf" | "context">;
  /** Kinbot's folder of what it keeps for sessions (`own-files.mts`), and where T3 keeps attachments and `request_secret`'s files. */
  files?: { botSessions: string; secrets: string; attachments: string };
  /**
   * The people's turns this conversation is at work for (null: it isn't known which one calls). Asked once for each call: what it may do,
   * what it may read and whose routine it makes are decided for the same people. Throws when it can't be told.
   */
  working?: (slug: string, threadId: string | null) => Promise<readonly GuestTurn[]>;
  /** (stage 2.11) Why this bot may not run this tool now (it is answering a person whose role doesn't allow it), or null. */
  guard?: (
    slug: string,
    name: string,
    turns: readonly GuestTurn[],
    args: Readonly<Record<string, unknown>>,
  ) => Promise<string | null>;
  /** Why this bot may not use one of the owner's MCP servers now, or null: what a connector's account needs. */
  upGuard?: (slug: string) => Promise<string | null>;
  /**
   * ("Acesso fino") The bot's level for one of the owner's MCP servers (tool-gate.mts `server`): the answer in its place, or
   * null to send the message on. `saw` is told what tools the server listed.
   */
  upGate?: {
    server: (
      slug: string,
      name: string,
      sent: unknown,
      list: () => Promise<ToolFacts[]>,
      signal?: AbortSignal,
      threadId?: string | null,
    ) => Promise<{ status: number; reply: unknown } | { yes: ReadonlySet<string> } | null>;
    saw: (slug: string, name: string, tools: ToolFacts[], page?: { cursor?: string; next?: string }) => Promise<void>;
  };
  /** Takes down what the bots do in the owner's servers (receipts.mts); it never stops a call. */
  receipts?: Pick<Receipts, "begin">;
  /** What the person it works for may read, asked from this conversation (`guest-reads.mts`); null in the server owner's turn. */
  reader?: (slug: string, threadId: string | null, turns: readonly GuestTurn[]) => Promise<GuestReader | null>;
  /** The conversation a routine posts to, null when it posts to none, undefined when it isn't known. */
  boundTo?: (routineId: string) => Promise<string | null | undefined>;
  log?: (line: string) => void;
  now?: () => number;
}) {
  const sessions = new Map<string, Session>();

  async function openSession(req: IncomingMessage, res: ServerResponse, bearer: string | null) {
    if (!tokenMatches(bearer, secret)) return json(res, 401, { error: "unauthorized" });
    let asked: RelaySession;
    try {
      asked = JSON.parse((await read(req, 64 << 10)).toString("utf8"));
    } catch {
      return json(res, 400, { error: "Bad request body." });
    }
    const endpoint = loopback(asked.endpoint);
    if (!endpoint || !/^[0-9a-f]{64}$/.test(asked.token) || typeof asked.authorization !== "string")
      return json(res, 400, { error: "Bad session." });
    const bot = await ownership.botOf(String(asked.cwd), String(asked.threadId ?? ""));
    if (!bot) {
      sessions.delete(asked.token);
      return json(res, 403, { error: "Not a bot's session." });
    }
    for (const [token, session] of sessions) if (now() - session.seen > GONE_MS) sessions.delete(token);
    if (!sessions.has(asked.token) && sessions.size >= MAX_SESSIONS)
      return json(res, 429, { error: "Too many sessions." });
    const held = sessions.get(asked.token);
    sessions.set(
      asked.token,
      Object.assign(held ?? ({ open: 0 } as Session), {
        bot,
        cwd: String(asked.cwd),
        threadId: String(asked.threadId ?? ""),
        endpoint,
        authorization: asked.authorization,
        up: new Set((Array.isArray(asked.up) ? asked.up : []).filter((name) => /^[\w.-]{1,64}$/.test(name))),
        view: typeof asked.view === "string" ? asked.view : "",
        seen: now(),
      }),
    );
    return json(res, 200, { ok: true });
  }

  async function whose(req: IncomingMessage, res: ServerResponse, bearer: string | null) {
    if (!tokenMatches(bearer, secret)) return json(res, 401, { error: "unauthorized" });
    try {
      const { cwd, threadId, key } = JSON.parse((await read(req, 64 << 10)).toString("utf8"));
      const bot = await ownership.botOf(String(cwd), String(threadId));
      const made = typeof key === "string" && /^[0-9a-f]{64}$/.test(key) ? key : null;
      const owner = !!bot && !!ownersAlone && (await ownersAlone(bot.slug, String(threadId), made));
      return json(res, 200, { owner: owner !== false, ...(owner === "common" ? { common: true } : {}) });
    } catch {
      return json(res, 503, { error: "Kinbot can't tell now." });
    }
  }

  /** One of T3's attachments that is in the thread's view, so the session reads it. */
  const attached = (session: Session, at: string) =>
    !!files &&
    path.dirname(session.view) === path.join(files.botSessions, "threads") &&
    path.dirname(at) === realpathSync(files.attachments) &&
    existsSync(path.join(session.view, "attachments", path.basename(at)));

  /** Where the session's own Claude puts its temporary files: a link the wrapper leaves in the thread's view, which no bot writes. */
  const ownTemp = (session: Session) => {
    if (!files || path.dirname(session.view) !== path.join(files.botSessions, "threads")) return null;
    try {
      return realpathSync(path.join(session.view, "tmp"));
    } catch {
      return null;
    }
  };

  /**
   * T3 may open a file for the bot only where its session could: its folder, its session's, the temporary one (but for what the wrapper
   * keeps from it there, other conversations' files), and what was attached.
   */
  const mayOpen = (session: Session) => (file: string) => {
    try {
      const at = realpathSync(file);
      const inside = (dir: string) => at.startsWith(realpathSync(dir) + path.sep);
      if ([session.bot.workspaceRoot, session.cwd].some(inside)) return true;
      const own = ownTemp(session);
      if (own !== null && at.startsWith(own + path.sep)) return true;
      return (inside(tmpdir()) && !privateTemp(at, tmpdir())) || attached(session, at);
    } catch {
      return false;
    }
  };

  /** A page over what T3 takes in a call goes by a file, where no bot reads or writes; T3 reads it at once. */
  const page =
    (session: Session): T3ToolContext["page"] =>
    (args) => {
      const made = wholePage(args, mayOpen(session));
      if ("refused" in made || made.html.length <= MAX_INLINE || !files) return made;
      const dir = path.join(files.botSessions, "pages");
      const file = path.join(dir, `${randomUUID()}.html`);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeFileSync(file, made.html, { mode: 0o600 });
      setTimeout(() => rmSync(file, { force: true }), PAGE_MS).unref();
      return { path: file };
    };

  /**
   * `request_secret`'s answer, as it comes (it may take an hour, with signs of life meanwhile): each file it names is put where the
   * session reads its own before the name goes on.
   */
  const secretTap = (session: Session) => {
    let tail = "";
    return new Transform({
      transform(chunk: Buffer, _encoding, done) {
        tail = (tail + chunk.toString("latin1")).slice(-(64 << 10));
        if (files)
          for (const name of secretNames(tail)) linkSecret(files.botSessions, session.view, files.secrets, name);
        done(null, chunk);
      },
    });
  };

  function forward(
    req: IncomingMessage,
    res: ServerResponse,
    session: Session,
    target: URL,
    body: Buffer | undefined,
    change?: (result: unknown) => unknown,
    tap?: () => Transform,
    receipt?: Watch | null,
  ) {
    const headers: Record<string, string> = { authorization: session.authorization };
    for (const name of FORWARDED_REQUEST) if (typeof req.headers[name] === "string") headers[name] = req.headers[name];
    if (body) headers["content-length"] = String(body.length);
    session.open++;
    // `http`, not `fetch`: a call may take an hour to answer (`request_secret` waits for the person), and this one sets no deadline.
    const upstream = http.request(target, { method: req.method, headers }, (answer) => {
      const status = answer.statusCode ?? 502;
      receipt?.status(status);
      if (status === 401 || (status >= 300 && status < 400)) {
        answer.resume();
        return json(res, 502, {
          error: "Kinbot's engine didn't take this session's tools. Start the conversation again.",
        });
      }
      const out: Record<string, string> = {};
      for (const name of FORWARDED_RESPONSE) {
        const value = answer.headers[name];
        if (typeof value === "string") out[name] = value;
      }
      if (!change || status !== 200) {
        res.writeHead(status, out);
        answer.on("error", () => res.destroy());
        const passed = receipt ? answer.pipe(tapOf(receipt.chunk)) : answer;
        return void (tap ? passed.pipe(tap()) : passed).pipe(res);
      }
      read(answer, MAX_LIST)
        .then((whole) => changeResults(whole.toString("utf8"), out["content-type"] ?? "", change))
        .then(
          (text) => {
            if (res.destroyed) return;
            res.writeHead(status, out);
            res.end(text);
          },
          () => json(res, 502, { error: "The engine's answer couldn't be read." }),
        );
    });
    upstream.on("error", () => {
      if (!res.destroyed) json(res, 502, { error: "Kinbot's engine didn't answer." });
    });
    res.on("close", () => {
      session.open--;
      upstream.destroy();
    });
    upstream.end(body);
  }

  /** Asks the server, on the session's own behalf, what tools it has (a restart forgot the list the session read). */
  async function listTools(req: IncomingMessage, session: Session, target: URL): Promise<ToolFacts[]> {
    const headers: Record<string, string> = { authorization: session.authorization };
    for (const name of FORWARDED_REQUEST) if (typeof req.headers[name] === "string") headers[name] = req.headers[name];
    const tools: ToolFacts[] = [];
    const signal = AbortSignal.timeout(20_000);
    let cursor: string | undefined;
    for (let count = 0; count < 100; count++) {
      const response = await fetch(target, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: "kinbot-tools",
          method: "tools/list",
          ...(cursor === undefined ? {} : { params: { cursor } }),
        }),
        signal,
        redirect: "error",
      });
      if (!response.ok) throw new Error("The server didn't list its tools.");
      let next: string | undefined;
      await changeResults(await response.text(), response.headers.get("content-type") ?? "", (result) => {
        tools.push(...toolsOf(result));
        next = nextOf(result);
        return result;
      });
      if (next === undefined) return tools;
      cursor = next;
    }
    throw new Error("The server's list of tools doesn't end.");
  }

  async function handle(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
    if (!localRequest(req)) return json(res, 403, { error: "T3's tools only accept local requests." });
    const bearer = bearerToken(req.headers.authorization);
    if (pathname === "/mcp/t3/session" && req.method === "POST") return openSession(req, res, bearer);
    if (pathname === "/mcp/t3/whose" && req.method === "POST") return whose(req, res, bearer);
    const session = bearer ? sessions.get(bearer) : undefined;
    // Not a 401, which would send the client looking for a sign-in: the relay speaks for its session again within seconds of a restart.
    if (!session) return json(res, 503, { error: DOWN });
    if (!["POST", "GET", "DELETE"].includes(req.method ?? "")) return json(res, 405, { error: "Method not allowed" });
    if (session.open >= MAX_OPEN) return json(res, 429, { error: "Too many requests open for this bot." });
    let body: Buffer | undefined;
    if (req.method === "POST")
      try {
        body = await read(req, MAX_BODY);
      } catch (error) {
        return json(res, (error as { status?: number }).status ?? 400, { error: "Bad request body." });
      }
    const base = session.endpoint.href.replace(/\/$/, "");
    const up = /^\/mcp\/t3\/up\/([\w.-]{1,64})$/.exec(pathname)?.[1];
    if (up !== undefined) {
      if (!session.up.has(up)) return json(res, 404, { error: "not found" });
      const target = new URL(`${base}/up/${up}`);
      if (!body || OWN_UP.has(up)) return forward(req, res, session, target, body);
      const slug = session.bot.slug;
      let sent: UpMessage | UpMessage[] | null;
      try {
        sent = unquietAll(JSON.parse(body.toString("utf8")));
      } catch {
        return json(res, 400, { error: "Bad request body." });
      }
      if ([sent].flat().some(usesAccount)) {
        const refused = await upGuard?.(session.bot.slug).catch(
          () => "Kinbot couldn't check whose message you are answering.",
        );
        if (refused) {
          log(`[t3-tools] ${session.bot.slug}: ${up} refused`);
          // As Executor's: one call answers as MCP does, a batch is refused whole.
          return Array.isArray(sent)
            ? json(res, 403, { error: refused })
            : json(res, 200, { jsonrpc: "2.0", id: sent?.id ?? null, result: t3Refusal(refused) });
        }
      }
      let yes: ReadonlySet<string> | undefined;
      if (upGate) {
        const cut = new AbortController();
        res.on("close", () => cut.abort());
        const held = await upGate
          .server(slug, up, sent, () => listTools(req, session, target), cut.signal, session.threadId || null)
          .catch(() => ({
            status: 200,
            reply: {
              jsonrpc: "2.0",
              id: [sent].flat()[0]?.id ?? null,
              result: t3Refusal("Kinbot couldn't check this call."),
            },
          }));
        if (held && "yes" in held) yes = held.yes;
        else if (held) {
          log(`[t3-tools] ${slug}: ${up} held by the bot's level`);
          return json(res, held.status, held.reply);
        }
      }
      const lists = [sent].flat().filter((one) => one?.method === "tools/list");
      const asked = (lists[0] as { params?: { cursor?: unknown } } | undefined)?.params?.cursor;
      const asIs = JSON.stringify(sent);
      const receipt = await receipts?.begin(slug, asIs, {
        server: up,
        approved: yes,
        threadId: session.threadId || null,
      });
      if (res.destroyed) return receipt?.cancel();
      res.on("close", () => receipt?.over());
      return forward(
        req,
        res,
        session,
        target,
        Buffer.from(asIs),
        // Of several lists at once, which page is which can't be told: they are read again when a call needs them.
        upGate && lists.length === 1
          ? async (result) => {
              if (Array.isArray((result as { tools?: unknown } | null)?.tools))
                await upGate
                  .saw(slug, up, toolsOf(result), {
                    ...(typeof asked === "string" ? { cursor: asked } : {}),
                    ...(nextOf(result) === undefined ? {} : { next: nextOf(result)! }),
                  })
                  .catch(() => {});
              return result;
            }
          : undefined,
        undefined,
        receipt,
      );
    }
    if (pathname !== "/mcp/t3") return json(res, 404, { error: "not found" });
    const target = new URL(base);
    if (!body) return forward(req, res, session, target, undefined);

    let message: any;
    try {
      message = unquietAll(JSON.parse(body.toString("utf8"))); // Before `quietPrompts` puts back the marks a prompt needs
    } catch {}
    // One message a request, as MCP has it: a batch would hide calls from the check.
    if (!message || typeof message !== "object" || Array.isArray(message))
      return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
    // What T3 gets is what was read here, so a key written twice can't mean one thing to each.
    const send = (change?: (result: unknown) => unknown, tap?: () => Transform) =>
      forward(req, res, session, target, Buffer.from(JSON.stringify(message)), change, tap);
    const method = message.method;
    if (method === undefined) return send(); // The client's answer to something T3 asked
    if (typeof method !== "string" || !(METHODS.has(method) || method.startsWith("notifications/"))) {
      if (message.id === undefined) return void res.writeHead(202).end();
      return json(res, 200, { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
    }
    if (method === "tools/list") return send(filterT3Tools);
    if (method !== "tools/call") return send();
    const name = String(message.params?.name ?? "");
    const args = message.params?.arguments ?? {};
    let context: T3ToolContext | undefined;
    let refused: string | null;
    let filter: ((result: unknown) => unknown) | undefined;
    let turns: readonly GuestTurn[] = [];
    try {
      turns = await working(session.bot.slug, session.threadId || null);
      context = await ownership.context(session.bot, page(session));
      const person = await reader?.(session.bot.slug, session.threadId || null, turns);
      if (person) context = forPerson(name, context, person, boundTo);
      refused =
        typeof args === "object" && !Array.isArray(args)
          ? await checkT3Call(name, args, context)
          : "The arguments must be an object.";
      if (refused === null) filter = await t3ResultFilter(name, args, context);
    } catch {
      refused = "Kinbot couldn't check with T3 Code whose this is. Try again in a few seconds.";
    }
    if (refused === null && guard)
      refused = await guard(session.bot.slug, name, turns, args).catch(
        () => "Kinbot couldn't check whose message you are answering.",
      );
    let answered: ((result: unknown) => Promise<void>) | undefined;
    if (refused === null && routineCall && ROUTINE_CALLS.has(name))
      try {
        const call = await routineCall(session.bot.slug, name, args, turns);
        if (call && "refused" in call) refused = call.refused;
        else answered = call?.answered;
      } catch {
        refused = "Kinbot couldn't record whose routine this is. Try again in a few seconds.";
      }
    if (refused !== null) {
      log(`[t3-tools] ${session.bot.slug}: ${/^\w{1,64}$/.test(name) ? name : "a tool"} refused`);
      return json(res, 200, { jsonrpc: "2.0", id: message.id ?? null, result: t3Refusal(refused) });
    }
    quietPrompts(name, args, turns.length > 0);
    message.params.arguments = args;
    if (name === "request_secret") return send(undefined, () => secretTap(session));
    const change = routineChange(name, args);
    if (answered || (change && routineChanged))
      // Written only when T3 says it did it: an error answer is nothing changed.
      return send(async (result) => {
        await answered?.(result).catch((error: Error) => log(`[t3-tools] whose routine: ${error.message}`));
        if (change && routineChanged && (result as { isError?: unknown } | null)?.isError !== true)
          routineChanged(session.bot.slug, change.change, change.enabled);
        return result;
      });
    send(filter);
  }

  /** Whether the server Claude calls `name` reaches this conversation through here, where each call to it is checked. */
  const serves = (slug: string, threadId: string, name: string) =>
    [...sessions.values()].some(
      (session) => session.bot.slug === slug && session.threadId === threadId && session.up.has(name),
    );

  return { handle, serves, sessions: () => sessions.size };
}
export type T3ToolsProxy = ReturnType<typeof createT3ToolsProxy>;
