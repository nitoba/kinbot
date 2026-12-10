// Stands between T3 Code and a bot's Claude session, outside the sandbox (docs/design/ISOLATION.md, "As ferramentas do T3").
// T3 hands a session its "t3-code" tools in one message on the session's stdin (`mcp_set_servers`): the address and a bearer that
// reaches every thread. The wrapper puts this program on that pipe. It gives the bearer to the gateway, and the session gets the
// gateway's address (`/mcp/t3`) and a bearer of its own instead. Every other byte passes as it came.
//   t3-tools-relay.mts <info file> <session's folder> <thread id>
// The gateway copies it to `$KINBOT_HOME/bin`, read-only for bots. No imports beyond Node's: it runs from that copy.
import { randomBytes } from "node:crypto";
import { readFileSync, realpathSync, writeSync } from "node:fs";
import http from "node:http";
import { fileURLToPath } from "node:url";

/** What the gateway writes for this program, where no bot reads: its address for these tools and the key to open a session with. */
export type RelayInfo = { url: string; secret: string };
/** What the gateway needs to serve one session's tools. */
export type RelaySession = {
  token: string;
  cwd: string;
  threadId: string;
  /** T3's own address and bearer for this session. */
  endpoint: string;
  authorization: string;
  /** The person's MCP servers T3 serves itself, at `<endpoint>/up/<name>`, with that same bearer. */
  up: string[];
};

type Server = { url?: unknown; headers?: Record<string, unknown> };
const T3 = "t3-code";
const SET_SERVERS = "mcp_set_servers";
const authorizationOf = (server: Server | undefined) => {
  const found = Object.entries(server?.headers ?? {}).find(([name]) => name.toLowerCase() === "authorization");
  return typeof found?.[1] === "string" ? found[1] : undefined;
};

/**
 * One line of the session's stdin, with T3's tools pointed at `proxyUrl`; `null` when it isn't a message that carries them, so the
 * line goes on as it came. Without a `proxyUrl` the tools are left out, and so is anything that would still carry T3's bearer. A message
 * that sets servers without T3's among them is one T3 doesn't send today: with no telling which of them carry its bearer, none passes.
 */
export function rewriteLine(
  line: string,
  proxyUrl: string | null,
  token: string,
): { line: string; t3?: Pick<RelaySession, "endpoint" | "authorization" | "up"> } | null {
  let message: any;
  try {
    message = JSON.parse(line);
  } catch {
    return null;
  }
  const servers = message?.type === "control_request" ? message.request?.servers : undefined;
  if (!servers || typeof servers !== "object" || !(T3 in servers || message.request.subtype === SET_SERVERS))
    return null;
  const t3: Server | undefined = servers[T3];
  if (!t3 || typeof t3 !== "object") {
    message.request.servers = {};
    return { line: JSON.stringify(message) };
  }
  const authorization = authorizationOf(t3);
  const endpoint = typeof t3.url === "string" ? t3.url.replace(/\/$/, "") : undefined;
  if (!endpoint || !authorization) {
    delete servers[T3];
    return { line: JSON.stringify(message) };
  }
  const origin = URL.parse(endpoint)?.origin;
  const up: string[] = [];
  const bearer = authorization.replace(/^Bearer\s+/i, "");
  for (const [name, server] of Object.entries(servers) as [string, Server][]) {
    const mine = name === T3;
    const routed = !mine && typeof server?.url === "string" && URL.parse(server.url)?.origin === origin;
    if (!mine && !routed && !JSON.stringify(server ?? null).includes(bearer)) continue;
    const at = mine ? "" : `/up/${name}`;
    if (!proxyUrl || (!mine && server.url !== endpoint + at)) {
      delete servers[name];
      continue;
    }
    if (routed) up.push(name);
    servers[name] = { ...server, url: proxyUrl + at, headers: { Authorization: `Bearer ${token}` } };
  }
  const out = JSON.stringify(message);
  // Never a byte of T3's bearer, wherever a later T3 might repeat it.
  if (out.includes(bearer)) {
    message.request.servers = {};
    return { line: JSON.stringify(message) };
  }
  return { line: out, t3: { endpoint, authorization, up } };
}

const readInfo = (file: string): RelayInfo | null => {
  try {
    const info = JSON.parse(readFileSync(file, "utf8"));
    return typeof info.url === "string" && typeof info.secret === "string" ? info : null;
  } catch {
    return null;
  }
};

/** Tells the gateway about the session; resolves either way. */
function register(info: RelayInfo, session: RelaySession, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const request = http.request(
      `${info.url}/session`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${info.secret}` },
        timeout: timeoutMs,
      },
      (response) => {
        response.resume();
        response.on("end", () => resolve(response.statusCode === 200));
        response.on("error", () => resolve(false));
      },
    );
    const timer = setTimeout(() => request.destroy(), timeoutMs);
    request.on("error", () => resolve(false));
    request.on("close", () => (clearTimeout(timer), resolve(false)));
    request.end(JSON.stringify(session));
  });
}

/** How long a session waits for the gateway before it starts without T3's tools. */
const REGISTER_MS = 2_000;
/** The gateway is told again this often: it forgets a session that stopped saying so, and learns of it after a restart. */
const ALIVE_MS = 15_000;

/** Writes to the session, all of it. */
const put = (bytes: Buffer) => {
  for (let at = 0; at < bytes.length;) {
    try {
      at += writeSync(1, bytes, at);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EAGAIN") continue;
      process.exit(0); // The session is gone
    }
  }
};

async function main() {
  const [infoFile = "", cwd = "", threadId = ""] = process.argv.slice(2);
  const token = randomBytes(32).toString("hex");
  let session: RelaySession | undefined;
  async function line(bytes: Buffer) {
    if (!bytes.includes("control_request") || !(bytes.includes(T3) || bytes.includes(SET_SERVERS))) return put(bytes);
    const info = readInfo(infoFile);
    const changed = rewriteLine(bytes.toString("utf8"), info?.url ?? null, token);
    if (!changed) return put(bytes);
    if (changed.t3 && info) {
      session = { token, cwd, threadId, ...changed.t3 };
      // Once more if it is refused or down: a gateway that is restarting answers in a moment. The session starts whatever it says.
      const until = Date.now() + REGISTER_MS;
      while (!(await register(info, session, Math.max(1, until - Date.now()))) && Date.now() + 250 < until)
        await new Promise((next) => setTimeout(next, 250));
    }
    put(Buffer.from(changed.line + "\n"));
  }
  setInterval(() => {
    const info = session && readInfo(infoFile);
    if (session && info) void register(info, session, REGISTER_MS);
  }, ALIVE_MS).unref();
  let held: Buffer[] = [];
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    let from = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, from)) {
      await line(Buffer.concat([...held, chunk.subarray(from, end + 1)]));
      held = [];
      from = end + 1;
    }
    if (from < chunk.length) held.push(Buffer.from(chunk.subarray(from)));
  }
  if (held.length) await line(Buffer.concat(held));
  process.exit(0);
}

const self = (() => {
  try {
    return realpathSync(process.argv[1] ?? "") === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
// `--check`: whether this starts at all, which the wrapper asks before it puts a session's stdin through it.
if (self && process.argv[2] !== "--check") void main().catch(() => process.exit(1));
