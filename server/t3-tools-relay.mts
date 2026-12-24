// Stands between T3 Code and a bot's Claude session, outside the sandbox (docs/design/ISOLATION.md, "As ferramentas do T3").
// T3 hands a session its "t3-code" tools in one message on the session's stdin (`mcp_set_servers`): the address and a bearer that
// reaches every thread. The wrapper puts this program on that pipe. It gives the bearer to the gateway, and the session gets the
// gateway's address (`/mcp/t3`) and a bearer of its own instead. Every other byte passes as it came.
// It also links the thread's attachments into the folder the session sees in place of T3's (#178, `own-files.mts`).
//   t3-tools-relay.mts <info file> <session's folder> <thread id> <T3's attachments> <the thread's view, or nothing> [<its key>]
//   t3-tools-relay.mts --folder <folder>                     Claude's name for it
//   t3-tools-relay.mts --seed <.claude.json> <copy> <folder> the copy a bot's session reads
//   t3-tools-relay.mts --servers <.claude.json> <copy>       only its MCP servers, of every folder
//   t3-tools-relay.mts --whose <info file> <folder> <thread id> [<its key>]   whose the conversation is: ends with 0 the owner's, 3 people's,
//                                                             5 the owner's, where the bot has only what is common (a room of theirs)
// The gateway copies it to `$KINBOT_HOME/bin`, read-only for bots. No imports beyond Node's: it runs from that copy.
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  linkSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import http from "node:http";
import path from "node:path";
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
  /** The thread's part of `bot-sessions/threads` (`own-files.mts`), or nothing. */
  view?: string;
};

type Server = { url?: unknown; headers?: Record<string, unknown> };
const T3 = "t3-code";
/** On a call to the bots' own server: the key of the conversation it comes from (`people-lock.mts`). */
export const CONVERSATION_HEADER = "x-kinbot-conversation";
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
  /** The conversation's key, for the bots' own server when T3 is what hands it over. */
  conversation = "",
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
    if (conversation && proxyUrl && server?.url === new URL("/mcp/bot", proxyUrl).href)
      servers[name] = { ...server, headers: { ...server.headers, [CONVERSATION_HEADER]: conversation } };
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

/** What the gateway says of a conversation (`/mcp/t3/whose`): whether it is the owner's alone, and hears only what is common. Null without an answer. */
type Whose = { owner: boolean; common?: boolean };
function ownersAlone(info: RelayInfo, cwd: string, threadId: string, key: string): Promise<Whose | null> {
  return new Promise((resolve) => {
    const request = http.request(
      `${info.url}/whose`,
      { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${info.secret}` } },
      (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("error", () => resolve(null));
        response.on("end", () => {
          try {
            const said = JSON.parse(text);
            resolve(response.statusCode === 200 && typeof said.owner === "boolean" ? said : null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    request.on("error", () => resolve(null));
    request.end(JSON.stringify({ cwd, threadId, ...(key ? { key } : {}) }));
  });
}
async function whose() {
  const [, infoFile = "", cwd = "", threadId = "", key = ""] = process.argv.slice(2);
  const info = readInfo(infoFile);
  const said = info && (await ownersAlone(info, cwd, threadId, key));
  process.exit(!said ? 4 : !said.owner ? 3 : said.common ? 5 : 0);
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

/** What T3 starts the names of a thread's attachments with: the thread's id, made plain, and then an id of the file's own. */
export function attachmentSegment(threadId: string): string {
  const plain = threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, 80)
    .replace(/[-_]+$/g, "");
  return plain === "pending" ? "_pending" : plain;
}
const FILE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9a-z])/i;

/** Whether a file in T3's attachments folder is one of the thread's, by its name (`executor_send_file` asks too, #338). */
export function threadAttachment(name: string, threadId: string): boolean {
  const prefix = `${attachmentSegment(threadId)}-`;
  return (
    prefix !== "-" && name.startsWith(prefix) && FILE_ID.test(name.slice(prefix.length)) && !name.endsWith(".part")
  );
}

/** Links the thread's attachments that aren't in its view yet. */
export function linkAttachments(attachments: string, view: string, threadId: string) {
  if (!attachments || !view || attachmentSegment(threadId) === "") return;
  let names: string[] = [];
  try {
    names = readdirSync(attachments);
  } catch {}
  for (const name of names) {
    if (!threadAttachment(name, threadId)) continue;
    const from = path.join(attachments, name);
    const to = path.join(view, "attachments", name);
    try {
      if (!lstatSync(from).isFile()) continue;
      try {
        linkSync(from, to);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") continue;
        copyFileSync(from, to);
        chmodSync(to, 0o600);
      }
    } catch {}
  }
}

/** The name Claude gives a folder in `~/.claude/projects`: cut at 200 characters, with a hash of the folder's path after it. */
export function claudeFolder(dir: string): string {
  const name = dir.replace(/[^a-zA-Z0-9]/g, "-");
  if (name.length <= 200) return name;
  let hash = 0;
  for (let at = 0; at < dir.length; at++) hash = ((hash << 5) - hash + dir.charCodeAt(at)) | 0;
  return `${name.slice(0, 200)}-${Math.abs(hash).toString(36)}`;
}

/** What a bot's `.claude.json` gets from the owner's: the sign-in, what was agreed to, and the MCP servers the owner's bots use. */
const FROM_OWNER = [
  "primaryApiKey",
  "customApiKeyResponses",
  "oauthAccount",
  "hasAvailableSubscription",
  "hasCompletedOnboarding",
  "lastOnboardingVersion",
  "bypassPermissionsModeAccepted",
  "hasTrustDialogHooksAccepted",
  "installMethod",
  "autoUpdates",
  "mcpServers",
];
type Config = Record<string, unknown>;
const isConfig = (value: unknown): value is Config => !!value && typeof value === "object" && !Array.isArray(value);

/** Brings a bot's copy of `.claude.json` up to date with the owner's. Throws when the owner's can't be read. */
export function seedClaudeConfig(ownerFile: string, copyFile: string, folder: string) {
  const owner: unknown = JSON.parse(readFileSync(ownerFile, "utf8"));
  if (!isConfig(owner)) throw new Error("not a config");
  let text = "";
  let copy: Config = {};
  try {
    text = readFileSync(copyFile, "utf8");
    const held: unknown = JSON.parse(text);
    if (isConfig(held)) copy = held;
  } catch {}
  for (const key of FROM_OWNER)
    if (owner[key] === undefined) delete copy[key];
    else copy[key] = owner[key];
  // Of the folders Claude knows, only the session's own.
  const known = isConfig(owner.projects) ? owner.projects[folder] : undefined;
  const projects = isConfig(copy.projects) ? copy.projects : {};
  if (known !== undefined && projects[folder] === undefined) copy.projects = { ...projects, [folder]: known };
  // In place, not renamed over: another session of the bot has this very file mounted.
  if (!text || JSON.stringify(copy) !== compact(text))
    writeFileSync(copyFile, JSON.stringify(copy, null, 2) + "\n", { mode: 0o600 });
}

/** Of the owner's `.claude.json` only the MCP servers and what was said of them, for each folder. Throws when it can't be read. */
export function copyClaudeServers(ownerFile: string, copyFile: string) {
  const owner: unknown = JSON.parse(readFileSync(ownerFile, "utf8"));
  if (!isConfig(owner)) throw new Error("not a config");
  const servers = (of: unknown) =>
    Object.fromEntries(Object.entries(isConfig(of) ? of : {}).filter(([key]) => /^mcp|mcp[a-z]*servers$/i.test(key)));
  const projects = Object.entries(isConfig(owner.projects) ? owner.projects : {});
  const copy = { ...servers(owner), projects: Object.fromEntries(projects.map(([dir, of]) => [dir, servers(of)])) };
  let held = "";
  try {
    held = readFileSync(copyFile, "utf8");
  } catch {}
  if (JSON.stringify(copy) !== held) writeFileSync(copyFile, JSON.stringify(copy), { mode: 0o600 });
}
const compact = (text: string) => {
  try {
    return JSON.stringify(JSON.parse(text));
  } catch {
    return null;
  }
};

async function main() {
  const [infoFile = "", cwd = "", threadId = "", attachments = "", view = "", conversation = ""] =
    process.argv.slice(2);
  linkAttachments(attachments, view, threadId);
  const token = randomBytes(32).toString("hex");
  let session: RelaySession | undefined;
  async function line(bytes: Buffer) {
    // T3 names a message's files in it, by their path: they are there by the time the session reads it.
    if (view && bytes.includes('"user"') && bytes.includes("attachments")) linkAttachments(attachments, view, threadId);
    if (!bytes.includes("control_request") || !(bytes.includes(T3) || bytes.includes(SET_SERVERS))) return put(bytes);
    const info = readInfo(infoFile);
    const changed = rewriteLine(bytes.toString("utf8"), info?.url ?? null, token, conversation);
    if (!changed) return put(bytes);
    if (changed.t3 && info) {
      session = { token, cwd, threadId, view, ...changed.t3 };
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
if (self && process.argv[2] === "--folder") process.stdout.write(claudeFolder(process.argv[3] ?? ""));
else if (self && process.argv[2] === "--seed")
  seedClaudeConfig(process.argv[3]!, process.argv[4]!, process.argv[5] ?? "");
else if (self && process.argv[2] === "--servers") copyClaudeServers(process.argv[3]!, process.argv[4]!);
else if (self && process.argv[2] === "--whose") void whose().catch(() => process.exit(4));
else if (self && process.argv[2] !== "--check") void main().catch(() => process.exit(1));
