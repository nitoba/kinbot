// (#338) A bot sends a file to a connected app without writing its own Executor client. The bot names the file (in its own folder,
// or an attachment of one of its own conversations) and Executor's `call` (the app tool's path, the account, the arguments with a
// `{"$file": …}` mark where the file goes); the gateway reads the file within the bot's limits, puts it in, and makes the call
// through the Executor proxy (`executor-proxy.mts` `request`): Executor's token, the bot's place on the Executor list, its approval
// mode and every revoke are the same as for the bot's own calls. An approval Executor asks for comes back to the bot, which answers
// it with `executor_send_file_resume` on the same Executor session the gateway keeps for it.
import { constants, promises as fs } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import type { ExecutorElicitationMode } from "./executor-config.mts";
import { threadAttachment } from "./t3-tools-relay.mts";
import type { ExtraTools, McpAuth } from "./vault-mcp.mts";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
type Args = Record<string, unknown>;
type Json = Record<string, unknown>;

/** The largest file a bot sends this way: Drive's simple upload takes 5 MB, an email attachment a little more. */
export const MAX_FILE_BYTES = 10 << 20;
/** The arguments a bot writes, before the file goes in. */
const MAX_INPUT_CHARS = 64 * 1024;
/** What comes back to the bot of Executor's answer. */
const MAX_RESULT_CHARS = 32 * 1024;
/** Executor's answer read at most. */
const MAX_ANSWER_BYTES = 4 << 20;
/** How long one call to Executor may take, upload included. */
const CALL_TIMEOUT_MS = 120_000;
/** How long an approval waits for the bot's answer, and how many one bot may have waiting. */
const APPROVAL_TTL_MS = 10 * 60_000;
const MAX_WAITING_PER_BOT = 8;
const PROTOCOL_VERSION = "2025-06-18";
/** Kinbot's and the harnesses' own files in a bot's folder: never a document to send anywhere. */
const NOT_SENT = new Set([".git", ".bot", ".codex", ".pi", ".claude", ".mcp.json"]);
const CONTENT_FORMS = new Set(["base64", "base64url", "email"]);
const FORMS = new Set([...CONTENT_FORMS, "name", "mimeType", "size", "sha256"]);
const MIME: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
  json: "application/json",
  xml: "application/xml",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  wav: "audio/wav",
  mp4: "video/mp4",
  ofx: "application/x-ofx",
};

const threadId = {
  type: "string",
  description: "The conversation the attachment is in; your main conversation when left out.",
};
export const SEND_FILE_TOOLS = [
  {
    name: "executor_send_file",
    title: "Send a file to a connected app",
    description:
      'Send a file from your folder, or an attachment of one of your conversations, to a connected app through Executor, without reading it into the chat or writing a script. Give the Executor call as you would to Executor\'s `call` (the tool\'s path, the account, its arguments) and put {"$file": "base64"} where the file\'s content goes (Drive\'s media upload: "body"). Other marks: "base64url"; "email" (an email with the file attached, base64url, for Gmail\'s message.raw: add to, subject, text, and cc or bcc if needed); "name", "mimeType", "size", "sha256" (the file\'s, for metadata fields). Exactly one content mark. Returns Executor\'s answer, the file\'s size and sha256, and whether the app\'s checksum matches when it gives one. A write that needs approval comes back as approval-required: answer it with executor_send_file_resume.',
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "The app tool's path, as Executor's search or describe gives it, e.g. tools[\"google-drive\"].api.files.driveFilesUpdateMedia",
        },
        accountId: { type: "string", description: "The account to use, as for Executor's call." },
        input: {
          type: "object",
          description: 'The tool\'s arguments, with {"$file": "base64"} (or another mark) where the file goes.',
        },
        file: { type: "string", description: "A file in your folder: its path, relative to your folder or absolute." },
        attachment: {
          type: "string",
          description: "Or an attachment: its file name, or its path as you see it.",
        },
        threadId,
        fileName: { type: "string", description: "The name the app gets (the email attachment's, the name mark's)." },
        mimeType: { type: "string", description: "The file's type, when its extension doesn't say it." },
      },
      required: ["path", "input"],
    },
  },
  {
    name: "executor_send_file_resume",
    title: "Answer an approval for a file sent to an app",
    description:
      "Answer the approval Executor asked for on executor_send_file (status approval-required): accept to send it, decline to stop. Ask the person first when your instructions say to. Approvals wait 10 minutes.",
    inputSchema: {
      type: "object",
      properties: {
        requestId: { type: "string", description: "The requestId executor_send_file returned." },
        action: { type: "string", enum: ["accept", "decline"] },
      },
      required: ["requestId", "action"],
    },
  },
] as const;

/** What the gateway knows of a bot: its folder on this computer, and its main conversation. */
export type SendingBot = { slug: string; workspaceRoot: string; mainThreadId?: string | null };
type Request = (
  slug: string,
  init: { method?: string; headers?: Record<string, string>; body?: string; fallback?: ExecutorElicitationMode },
) => Promise<{ response: Response; done: () => void }>;

export type SendFileDeps = {
  /** The bot, when its folder is on this computer. */
  bot: (slug: string) => Promise<SendingBot | null>;
  /** Whether the conversation is the bot's (T3's record, never the bot's own files). */
  ownsThread: (bot: SendingBot, threadId: string) => Promise<boolean>;
  /** T3's attachments folder, as the gateway sees it. */
  attachments: string | null;
  /** The Executor proxy's `request` and `generation`. */
  request: Request;
  generation: (slug: string) => string;
  maxBytes?: number;
  approvalTtlMs?: number;
  log?: (line: string) => void;
};

const json = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const refusal = (message: string) => Object.assign(new Error(message), { refusal: true });
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const inside = (root: string, file: string) => file !== root && file.startsWith(root + path.sep);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

type FileRead = { bytes: Buffer; name: string; mimeType: string; sha256: string; md5: string };

/**
 * Opens `file` only if it is a regular file whose real place is inside `root`: no link out (the last part is opened with
 * O_NOFOLLOW, and the open file's own place is checked again, so a folder swapped for a link meanwhile is caught), one name only
 * (a hard link could be a file from outside), at most `max` bytes.
 */
async function readWithin(root: string, file: string, max: number, { singleLink }: { singleLink: boolean }) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw refusal("That isn't a file.");
    if (singleLink && stat.nlink > 1)
      throw refusal("That file has another name outside your folder (a hard link). Copy it in your folder first.");
    if (stat.size > max) throw refusal(`That file is too big to send this way (the limit is ${max >> 20} MB).`);
    let opened: string | null = null;
    try {
      opened = await fs.readlink(`/proc/self/fd/${handle.fd}`);
    } catch {
      /* no /proc here: checked below by what the path is now */
    }
    if (opened === null) {
      const again = await fs.realpath(file);
      const now = await fs.stat(again);
      if (!inside(root, again) || now.ino !== stat.ino || now.dev !== stat.dev)
        throw refusal("That file changed while it was read.");
    } else if (!inside(root, opened)) throw refusal("Only files in your own folder can be sent.");
    const buffer = Buffer.alloc(Math.min(stat.size, max) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > max) throw refusal(`That file is too big to send this way (the limit is ${max >> 20} MB).`);
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

/** A file of the bot's folder, by a path relative to it or absolute. */
async function folderFile(bot: SendingBot, requested: string, max: number): Promise<Buffer> {
  if (!requested || requested.includes("\0")) throw refusal("file must be a path in your folder.");
  let root: string, real: string;
  try {
    root = await fs.realpath(bot.workspaceRoot);
  } catch {
    throw refusal("Your folder isn't on this computer.");
  }
  try {
    real = await fs.realpath(path.resolve(bot.workspaceRoot, requested));
  } catch {
    throw refusal("That file doesn't exist in your folder.");
  }
  if (!inside(root, real)) throw refusal("Only files in your own folder can be sent.");
  if (NOT_SENT.has(path.relative(root, real).split(path.sep)[0]!))
    throw refusal("That is one of your tools' own files, not a document to send.");
  try {
    return await readWithin(root, real, max, { singleLink: true });
  } catch (error) {
    if ((error as { refusal?: boolean }).refusal) throw error;
    throw refusal("That file couldn't be read.");
  }
}

/** An attachment of one of the bot's conversations, in T3's folder. */
async function attachmentFile(deps: SendFileDeps, bot: SendingBot, requested: string, thread: string, max: number) {
  if (!deps.attachments) throw refusal("Attachments can't be read on this server.");
  if (!thread) throw refusal("threadId is required: the conversation the attachment is in.");
  const name = path.basename(requested);
  if (!threadAttachment(name, thread)) throw refusal("That isn't an attachment of that conversation.");
  if (thread !== bot.mainThreadId && !(await deps.ownsThread(bot, thread).catch(() => false)))
    throw refusal("That conversation isn't yours.");
  let root: string;
  try {
    root = await fs.realpath(deps.attachments);
  } catch {
    throw refusal("That attachment doesn't exist.");
  }
  try {
    // The view of a conversation holds a second name for each of its attachments, so more than one is normal here.
    return await readWithin(root, path.join(root, name), max, { singleLink: false });
  } catch (error) {
    if ((error as { refusal?: boolean }).refusal) throw error;
    throw refusal("That attachment doesn't exist.");
  }
}

const header = (value: unknown, field: string) => {
  const line = text(value);
  if (/[\r\n\0]/.test(line)) throw refusal(`${field} can't have line breaks.`);
  return line;
};
/** A header's words, encoded when they aren't plain ASCII. */
const words = (value: string) =>
  /^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value).toString("base64")}?=`;
const wrapped = (bytes: Buffer) => (bytes.toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");

/** An email with the file attached, as RFC 822 (what Gmail's `message.raw` holds, base64url). */
export function emailWith(mark: Json, file: FileRead): Buffer {
  const to = header(mark.to, "to");
  if (!to) throw refusal('The "email" mark needs to.');
  const boundary = `kinbot-${randomBytes(12).toString("hex")}`;
  const name = file.name.replace(/["\\\r\n]/g, "_");
  const filename = /^[\x20-\x7e]*$/.test(name) ? `filename="${name}"` : `filename*=UTF-8''${encodeURIComponent(name)}`;
  const lines = [
    `To: ${to}`,
    ...(text(mark.cc) ? [`Cc: ${header(mark.cc, "cc")}`] : []),
    ...(text(mark.bcc) ? [`Bcc: ${header(mark.bcc, "bcc")}`] : []),
    `Subject: ${words(header(mark.subject, "subject"))}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrapped(Buffer.from(typeof mark.text === "string" ? mark.text : "")),
    `--${boundary}`,
    `Content-Type: ${file.mimeType}; name="${words(name)}"`,
    `Content-Disposition: attachment; ${filename}`,
    "Content-Transfer-Encoding: base64",
    "",
    wrapped(file.bytes),
    `--${boundary}--`,
    "",
  ];
  return Buffer.from(lines.join("\r\n"));
}

/** The arguments with every `{"$file": …}` mark replaced; exactly one mark carries the content. */
export function fillMarks(input: unknown, file: FileRead): unknown {
  let content = 0;
  const walk = (value: unknown, depth: number): unknown => {
    if (depth > 32) throw refusal("input is nested too deep.");
    if (Array.isArray(value)) return value.map((item) => walk(item, depth + 1));
    if (!object(value)) return value;
    if (!("$file" in value))
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, walk(item, depth + 1)]));
    const form = value.$file;
    if (typeof form !== "string" || !FORMS.has(form))
      throw refusal(`Unknown mark {"$file": ${JSON.stringify(form)}}. Use one of: ${[...FORMS].join(", ")}.`);
    if (CONTENT_FORMS.has(form)) content++;
    switch (form) {
      case "base64":
        return file.bytes.toString("base64");
      case "base64url":
        return file.bytes.toString("base64url");
      case "email":
        return emailWith(value, file).toString("base64url");
      case "name":
        return file.name;
      case "mimeType":
        return file.mimeType;
      case "size":
        return file.bytes.length;
      default:
        return file.sha256;
    }
  };
  const filled = walk(input, 0);
  if (content !== 1)
    throw refusal(
      content
        ? 'Put the file in once: only one {"$file": "base64"}, "base64url" or "email" mark.'
        : 'Mark where the file goes in input, e.g. "body": {"$file": "base64"}.',
    );
  return filled;
}

/** An MCP session with Executor, made through the proxy for one bot. */
function executorSession(request: Request, slug: string) {
  let id: string | undefined;
  let version = PROTOCOL_VERSION;
  let next = 0;
  const headers = () => ({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": version,
    ...(id ? { "mcp-session-id": id } : {}),
  });

  /** Executor asks the client something (it shouldn't: no capability was offered): the answer is no. */
  async function answer(message: Json) {
    const reply =
      message.method === "elicitation/create"
        ? { jsonrpc: "2.0", id: message.id, result: { action: "decline" } }
        : { jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Not supported" } };
    const sent = await request(slug, { headers: headers(), body: JSON.stringify(reply), fallback: "model" }).catch(
      () => null,
    );
    await sent?.response.body?.cancel().catch(() => {});
    sent?.done();
  }

  async function rpc(method: string, params: Json, notify = false): Promise<Json | undefined> {
    const own = notify ? undefined : ++next;
    const message = { jsonrpc: "2.0", method, params, ...(own === undefined ? {} : { id: own }) };
    const { response, done } = await request(slug, {
      headers: headers(),
      body: JSON.stringify(message),
      fallback: "model",
    });
    const timer = setTimeout(done, CALL_TIMEOUT_MS);
    try {
      if (response.status === 404 && id) throw refusal("Executor forgot this session. Send the file again.");
      if (!response.ok) throw refusal(`Executor refused the request (${response.status}).`);
      id = response.headers.get("mcp-session-id") ?? id;
      if (notify || !response.body) return undefined;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const sse = !/application\/json/i.test(response.headers.get("content-type") ?? "");
      let buffered = "";
      let size = 0;
      for (;;) {
        const { value, done: ended } = await reader.read();
        if (value) {
          size += value.length;
          if (size > MAX_ANSWER_BYTES) throw refusal("Executor's answer was too long.");
          buffered += decoder.decode(value, { stream: true });
        }
        if (sse) {
          const events = buffered.replace(/\r\n/g, "\n").split("\n\n");
          buffered = ended ? "" : events.pop()!;
          for (const event of events) {
            const data = event
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).replace(/^ /, ""))
              .join("\n");
            if (!data) continue;
            let parsed: unknown;
            try {
              parsed = JSON.parse(data);
            } catch {
              continue;
            }
            if (!object(parsed)) continue;
            if (parsed.id === own && ("result" in parsed || "error" in parsed)) {
              await reader.cancel().catch(() => {});
              return parsed;
            }
            if (typeof parsed.method === "string" && parsed.id !== undefined) void answer(parsed);
          }
        }
        if (ended) break;
      }
      if (sse) throw refusal("Executor ended the answer without a result.");
      const parsed = JSON.parse(buffered);
      if (!object(parsed)) throw refusal("Executor's answer couldn't be read.");
      return parsed;
    } catch (error) {
      if ((error as { refusal?: boolean }).refusal) throw error;
      throw refusal("Executor's answer couldn't be read, or took too long.");
    } finally {
      clearTimeout(timer);
      done();
    }
  }

  return {
    async open() {
      const hello = await rpc("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "kinbot-send-file", version: "1" },
      });
      if (!object(hello?.result)) throw refusal("Executor didn't start a session.");
      if (typeof hello.result.protocolVersion === "string") version = hello.result.protocolVersion;
      await rpc("notifications/initialized", {}, true);
    },
    /** One of Executor's tools; its result, or a refusal with Executor's words. */
    async tool(name: string, args: Json): Promise<Json> {
      const reply = await rpc("tools/call", { name, arguments: args });
      if (!reply || object(reply.error)) {
        const reason = object(reply?.error) ? String(reply.error.message ?? "") : "";
        throw refusal(`Executor refused ${name}${reason ? `: ${reason.slice(0, 500)}` : "."}`);
      }
      const result = object(reply.result) ? reply.result : {};
      const content = Array.isArray(result.content) ? result.content : [];
      const said = content.find((part): part is { type: "text"; text: string } => part?.type === "text")?.text ?? "";
      if (result.isError) throw refusal(`Executor: ${said.slice(0, 2000) || "the call failed."}`);
      if (object(result.structuredContent)) return result.structuredContent;
      try {
        const parsed = JSON.parse(said);
        return object(parsed) ? parsed : { value: parsed };
      } catch {
        return { text: said };
      }
    },
    /** Ends the session at Executor, best effort. */
    async close() {
      if (!id) return;
      const sent = await request(slug, { method: "DELETE", headers: headers(), fallback: "model" }).catch(() => null);
      await sent?.response.body?.cancel().catch(() => {});
      sent?.done();
    },
  };
}
type Session = ReturnType<typeof executorSession>;
type Waiting = {
  slug: string;
  session: Session;
  generation: string;
  file: { name: string; size: number; sha256: string; md5: string };
  timer: ReturnType<typeof setTimeout>;
};

/** The app's answer inside Executor's `call` result, where Drive puts its checksums. */
function appValue(result: Json): Json | null {
  const execution = object(result.execution) ? result.execution : null;
  const item = execution && object(execution.value) ? execution.value : null;
  return item && object(item.value) ? item.value : null;
}

export function createSendFileTools(deps: SendFileDeps): ExtraTools & { forget(slug?: string): void } {
  const max = deps.maxBytes ?? MAX_FILE_BYTES;
  const ttl = deps.approvalTtlMs ?? APPROVAL_TTL_MS;
  const log = deps.log ?? (() => {});
  const waiting = new Map<string, Waiting>();

  const drop = (requestId: string) => {
    const entry = waiting.get(requestId);
    if (!entry) return;
    waiting.delete(requestId);
    clearTimeout(entry.timer);
    void entry.session.close();
  };
  const keep = (requestId: string, entry: Omit<Waiting, "timer">) => {
    drop(requestId);
    const mine = [...waiting].filter(([, other]) => other.slug === entry.slug);
    if (mine.length >= MAX_WAITING_PER_BOT) drop(mine[0]![0]);
    const timer = setTimeout(() => drop(requestId), ttl);
    timer.unref?.();
    waiting.set(requestId, { ...entry, timer });
  };

  /** What the bot gets back: Executor's answer, the file, the checksum check, or the approval to answer. */
  async function settle(slug: string, session: Session, result: Json, file: Waiting["file"]): Promise<ToolResult> {
    const sent = { name: file.name, size: file.size, sha256: file.sha256 };
    if (result.status === "approval-required" && typeof result.requestId === "string") {
      keep(result.requestId, { slug, session, generation: deps.generation(slug), file });
      return json({
        status: "approval-required",
        requestId: result.requestId,
        invocation: result.invocation,
        file: sent,
        note: "Executor asks before this write. Ask the person if your instructions say so, then call executor_send_file_resume with this requestId.",
      });
    }
    void session.close();
    const value = appValue(result);
    const sha = typeof value?.sha256Checksum === "string" ? value.sha256Checksum.toLowerCase() : null;
    const md5 = typeof value?.md5Checksum === "string" ? value.md5Checksum.toLowerCase() : null;
    const checksum =
      sha !== null
        ? sha === file.sha256
          ? "matches"
          : "differs"
        : md5 !== null
          ? md5 === file.md5
            ? "matches"
            : "differs"
          : "not given";
    const execution = object(result.execution) ? result.execution : null;
    const item = execution && object(execution.value) ? execution.value : null;
    const ok = result.status === "completed" && execution?.ok !== false && item?.ok !== false;
    let answer = JSON.stringify(result);
    if (answer.length > MAX_RESULT_CHARS) answer = `${answer.slice(0, MAX_RESULT_CHARS)}… (cut)`;
    const body = { status: result.status ?? null, ok, checksum, file: sent, executor: answer };
    if (checksum === "differs")
      return fail(
        JSON.stringify({
          ...body,
          note: "The app has different bytes than the file. Check it there before sending again.",
        }),
      );
    return ok ? json(body) : fail(JSON.stringify(body));
  }

  async function send(slug: string, args: Args): Promise<ToolResult> {
    const toolPath = text(args.path);
    if (!toolPath)
      return fail(
        'path is required: the app tool\'s path from Executor, e.g. tools["google-drive"].api.files.driveFilesUpdateMedia',
      );
    if (!object(args.input)) return fail("input is required: the tool's arguments, with the file's mark.");
    if (JSON.stringify(args.input).length > MAX_INPUT_CHARS)
      return fail("input is too long: the file goes in by its mark.");
    const fileArg = text(args.file),
      attachmentArg = text(args.attachment);
    if (Boolean(fileArg) === Boolean(attachmentArg))
      return fail("Give file (in your folder) or attachment, one of them.");
    const bot = await deps.bot(slug);
    if (!bot) return fail("Your folder isn't on this computer, so the gateway can't send files from it.");
    const bytes = fileArg
      ? await folderFile(bot, fileArg, max)
      : await attachmentFile(deps, bot, attachmentArg, text(args.threadId) || (bot.mainThreadId ?? ""), max);
    const name = header(args.fileName, "fileName") || path.basename(fileArg || attachmentArg);
    const extension = path.extname(name).slice(1).toLowerCase();
    const mimeType = header(args.mimeType, "mimeType") || MIME[extension] || "application/octet-stream";
    const file: FileRead = {
      bytes,
      name,
      mimeType,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      md5: createHash("md5").update(bytes).digest("hex"),
    };
    const input = fillMarks(args.input, file);
    const accountId = text(args.accountId);
    const session = executorSession(deps.request, slug);
    try {
      await session.open();
      const result = await session.tool("call", {
        calls: { path: toolPath, input: { ...(accountId ? { accountId } : {}), input } },
      });
      log(`${slug}: executor_send_file ${toolPath} ${bytes.length} bytes`);
      return await settle(slug, session, result, { name, size: bytes.length, sha256: file.sha256, md5: file.md5 });
    } catch (error) {
      void session.close();
      throw error;
    }
  }

  async function resume(slug: string, args: Args): Promise<ToolResult> {
    const requestId = text(args.requestId);
    const action = args.action;
    if (action !== "accept" && action !== "decline") return fail('action must be "accept" or "decline".');
    const entry = waiting.get(requestId);
    if (!entry || entry.slug !== slug)
      return fail("No approval is waiting with that requestId (they wait 10 minutes). Send the file again.");
    waiting.delete(requestId);
    clearTimeout(entry.timer);
    if (entry.generation !== deps.generation(slug)) {
      void entry.session.close();
      return fail("Executor's setup changed since. Send the file again.");
    }
    try {
      const result = await entry.session.tool("resume", { requestId, response: { action, content: {} } });
      log(`${slug}: executor_send_file_resume ${action}`);
      return await settle(slug, entry.session, result, entry.file);
    } catch (error) {
      void entry.session.close();
      throw error;
    }
  }

  return {
    tools: SEND_FILE_TOOLS,
    instructions:
      "Also executor_send_file: send a file from your folder, or a conversation's attachment, to a connected app through Executor (a Drive upload, an email attachment) without writing a script.",
    async call(name, args: Args, context: { auth: McpAuth }): Promise<ToolResult> {
      // The shared bearer names no bot: Executor is a bot's own, as on `/mcp/executor`.
      const slug = context.auth.botSlug;
      if (!slug) return fail("Executor needs a bot's own token.");
      try {
        return name === "executor_send_file" ? await send(slug, args) : await resume(slug, args);
      } catch (error) {
        const message = (error as { message?: unknown })?.message;
        return fail(typeof message === "string" && message ? message : "The file couldn't be sent.");
      }
    },
    /** Forgets the approvals waiting (all, or one bot's), ending their sessions. */
    forget(slug?: string) {
      for (const [requestId, entry] of waiting) if (slug === undefined || entry.slug === slug) drop(requestId);
    },
  };
}
