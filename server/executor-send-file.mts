// (#338) A bot sends a file to a connected app without writing its own Executor client. The bot names the file (in its own folder,
// or an attachment of one of its own conversations) and Executor's `call` (the app tool's path, the account, the arguments with a
// `{"$file": …}` mark where the file goes); the gateway reads the file within the bot's limits, puts it in, and makes the call
// through the Executor proxy (`executor-proxy.mts` `request`): Executor's token, the bot's place on the Executor list, its approval
// mode and every revoke are the same as for the bot's own calls. An approval Executor asks for comes back to the bot, which answers
// it with `executor_send_file_resume` on the same Executor session the gateway keeps for it.
import { constants, promises as fs } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { neverSendsFile, type ApprovalRule } from "../shared/approval-rules.mts";
import type { ExecutorElicitationMode } from "./executor-config.mts";
import { MAX_BODY } from "./executor-proxy.mts";
import { threadAttachment } from "./t3-tools-relay.mts";
import type { ExtraTools, McpAuth } from "./vault-mcp.mts";

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};
type Args = Record<string, unknown>;
type Json = Record<string, unknown>;

/**
 * The largest file a bot sends this way: Drive's simple upload takes 5 MB. With the file in, a call must fit the proxy's body
 * (`MAX_BODY`, 8 MB): base64 makes 5 MB about 6.7 MB, and the email mark (base64 lines, then base64url) about 1.83 times the file,
 * so an email takes about 4 MB; a bigger one is refused before anything is sent (#339 review).
 */
export const MAX_FILE_BYTES = 5 << 20;
/** The arguments a bot writes, before the file goes in. */
const MAX_INPUT_CHARS = 64 * 1024;
/** What comes back to the bot of Executor's answer, and of any one text in it. */
const MAX_RESULT_CHARS = 32 * 1024;
const MAX_TEXT_CHARS = 2_000;
/** Executor's answer read at most: room for an answer that repeats the whole call, the file in it (it is cut out before the bot sees it). */
const MAX_ANSWER_BYTES = 3 * MAX_BODY;
/** How long Executor has to start answering once the call is up, and then to finish its answer. */
const ANSWER_TIMEOUT_MS = 30_000;
const CALL_TIMEOUT_MS = 120_000;
/** The slowest upload allowed for, on top of the answer's time (#339 review: 30 s in all made a slow upload look unanswered). */
const UPLOAD_BYTES_PER_SECOND = 64 * 1024;
/** How long an approval waits for the bot's answer, and how many one bot may have waiting. */
const APPROVAL_TTL_MS = 10 * 60_000;
const MAX_WAITING_PER_BOT = 8;
/** Files one bot may be sending at once: each holds the file and its encoded copies in memory. */
export const MAX_SENDING_PER_BOT = 2;
/** What a bot is told when a write may have reached the app without its answer reaching Kinbot. */
const MAYBE_SENT =
  "Executor didn't answer in time, after the file was sent to it. It may have been sent: check in the app before trying again.";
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
      'Send a file from your folder, or an attachment of one of your conversations, to a connected app through Executor, without reading it into the chat or writing a script. Give the Executor call as you would to Executor\'s `call` (the tool\'s path, the account, its arguments) and put {"$file": "base64"} where the file\'s content goes (Drive\'s media upload: "body"). Other marks: "base64url"; "email" (an email with the file attached, base64url, for Gmail\'s message.raw: add to, subject, text, and cc or bcc if needed); "name", "mimeType", "size", "sha256" (the file\'s, for metadata fields). Exactly one content mark. Files up to 5 MB (about 4 MB with the email mark). Returns Executor\'s answer (the file\'s content shown as <file: …>), the file\'s size and sha256, and whether the app\'s checksum matches when it gives one. A write that needs approval comes back as approval-required: answer it with executor_send_file_resume. If it says the file may have been sent, check in the app before sending it again: never send twice blindly.',
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "The app tool's path, as Executor's search or describe gives it, e.g. tools[\"google-drive\"].api.files.driveFilesUpdateMedia",
        },
        accountId: {
          type: "string",
          description: "The account to use, as for Executor's call.",
        },
        input: {
          type: "object",
          description: 'The tool\'s arguments, with {"$file": "base64"} (or another mark) where the file goes.',
        },
        file: {
          type: "string",
          description: "A file in your folder: its path, relative to your folder or absolute.",
        },
        attachment: {
          type: "string",
          description: "Or an attachment: its file name, or its path as you see it.",
        },
        threadId,
        fileName: {
          type: "string",
          description: "The name the app gets (the email attachment's, the name mark's).",
        },
        mimeType: {
          type: "string",
          description: "The file's type, when its extension doesn't say it.",
        },
      },
      required: ["path", "input"],
    },
  },
  {
    name: "executor_send_file_resume",
    title: "Answer an approval for a file sent to an app",
    description:
      "Answer the approval Executor asked for on executor_send_file (status approval-required): accept to send it, decline to stop. Ask the person first when your instructions say to. Approvals wait 10 minutes. If the answer says the file may have been sent, check in the app before sending it again.",
    inputSchema: {
      type: "object",
      properties: {
        requestId: {
          type: "string",
          description: "The requestId executor_send_file returned.",
        },
        action: { type: "string", enum: ["accept", "decline"] },
      },
      required: ["requestId", "action"],
    },
  },
] as const;

/** What the gateway knows of a bot: its folder on this computer, and its main conversation. */
export type SendingBot = {
  slug: string;
  workspaceRoot: string;
  mainThreadId?: string | null;
};
type Request = (
  slug: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    fallback?: ExecutorElicitationMode;
    timeoutMs?: number;
    signal?: AbortSignal;
    lane?: "ahead";
  },
) => Promise<{ response: Response; done: () => void }>;

/** `signal`: gives the call up. `lane`: whose places it takes at the proxy. */
type CallHow = { signal?: AbortSignal; lane?: "ahead" };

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
  /** The bot's Always allow and Never rules (#62): a Never on Executor stops this tool too. */
  rules?: (slug: string) => Promise<readonly ApprovalRule[]>;
  maxBytes?: number;
  approvalTtlMs?: number;
  /** For tests: how long Executor has to start answering (the upload's time comes on top), and to finish. */
  answerTimeoutMs?: number;
  callTimeoutMs?: number;
  log?: (line: string) => void;
};

const json = (value: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});
const fail = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
  isError: true,
});
const refusal = (message: string) => Object.assign(new Error(message), { refusal: true });
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const inside = (root: string, file: string) => file !== root && file.startsWith(root + path.sep);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

type FileRead = {
  bytes: Buffer;
  name: string;
  mimeType: string;
  sha256: string;
  md5: string;
};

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
    return await readWithin(root, path.join(root, name), max, {
      singleLink: false,
    });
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
const ASCII = /^[\x20-\x7e]*$/;
/** A header's words, encoded when they aren't plain ASCII. */
const words = (value: string) => (ASCII.test(value) ? value : `=?UTF-8?B?${Buffer.from(value).toString("base64")}?=`);
/**
 * A header's text, encoded when it isn't plain ASCII, as encoded words of at most 75 characters (RFC 2047), folded onto lines of
 * their own: 45 bytes each (60 in base64), never splitting a character.
 */
export function encodedWords(value: string): string {
  if (ASCII.test(value)) return value;
  const out: string[] = [];
  let chunk = "";
  for (const char of value) {
    if (Buffer.byteLength(chunk + char) > 45) {
      out.push(chunk);
      chunk = "";
    }
    chunk += char;
  }
  if (chunk) out.push(chunk);
  return out.map((part) => `=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`).join("\r\n ");
}
/** A parameter's value as RFC 5987 says (`filename*`): `encodeURIComponent` leaves `'()*` as they are, which the grammar doesn't allow. */
const extValue = (value: string) =>
  encodeURIComponent(value).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
const wrapped = (bytes: Buffer) => (bytes.toString("base64").match(/.{1,76}/g) ?? []).join("\r\n");

/** An email with the file attached, as RFC 822 (what Gmail's `message.raw` holds, base64url). */
export function emailWith(mark: Json, file: FileRead): Buffer {
  const to = header(mark.to, "to");
  if (!to) throw refusal('The "email" mark needs to.');
  const boundary = `kinbot-${randomBytes(12).toString("hex")}`;
  const name = file.name.replace(/["\\\r\n]/g, "_");
  const filename = ASCII.test(name) ? `filename="${name}"` : `filename*=UTF-8''${extValue(name)}`;
  const lines = [
    `To: ${to}`,
    ...(text(mark.cc) ? [`Cc: ${header(mark.cc, "cc")}`] : []),
    ...(text(mark.bcc) ? [`Bcc: ${header(mark.bcc, "bcc")}`] : []),
    `Subject: ${encodedWords(header(mark.subject, "subject"))}`,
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

/** The arguments with every `{"$file": …}` mark replaced, and the text the one content mark became. */
export function fillMarks(input: unknown, file: FileRead): { input: unknown; content: string } {
  let content = 0;
  let filledContent = "";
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
        return (filledContent = file.bytes.toString("base64"));
      case "base64url":
        return (filledContent = file.bytes.toString("base64url"));
      case "email":
        return (filledContent = emailWith(value, file).toString("base64url"));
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
  return { input: filled, content: filledContent };
}

/**
 * What of Executor's words may reach the bot (#339 review): the file's content as it was put in (and a long piece of it, when
 * Executor cut it) becomes `marker`, and a text longer than `MAX_TEXT_CHARS` is cut. An approval that repeats the call must not
 * put the whole file in the bot's context.
 */
export function scrubber(content: string, marker: string, head = content.slice(0, 64)) {
  const piece = /[A-Za-z0-9+/_-]{200,}={0,2}/g;
  const scrubText = (value: string): string => {
    let out = content && value.includes(content) ? value.split(content).join(marker) : value;
    if (head.length === 64)
      out = out.replace(piece, (run) =>
        run.startsWith(head) || (content && content.includes(run.slice(0, 64))) ? marker : run,
      );
    return out.length > MAX_TEXT_CHARS ? `${out.slice(0, MAX_TEXT_CHARS)}… (cut)` : out;
  };
  const value = (item: unknown, depth = 0): unknown => {
    if (typeof item === "string") return scrubText(item);
    if (depth > 32) return "…";
    if (Array.isArray(item)) return item.map((entry) => value(entry, depth + 1));
    if (object(item))
      return Object.fromEntries(Object.entries(item).map(([key, entry]) => [key, value(entry, depth + 1)]));
    return item;
  };
  /** The value scrubbed, as JSON of at most `MAX_RESULT_CHARS`: whole when it fits, else its cut text. */
  const capped = (item: unknown): unknown => {
    const scrubbed = value(item);
    const said = JSON.stringify(scrubbed) ?? "null";
    return said.length > MAX_RESULT_CHARS ? `${said.slice(0, MAX_RESULT_CHARS)}… (cut)` : scrubbed;
  };
  return { text: scrubText, value, capped };
}
type Scrub = ReturnType<typeof scrubber>;

/** An MCP session with Executor, made through the proxy for one bot. */
export function executorSession(
  request: Request,
  slug: string,
  {
    answerMs = ANSWER_TIMEOUT_MS,
    callMs = CALL_TIMEOUT_MS,
    client = "kinbot-send-file",
  }: { answerMs?: number; callMs?: number; client?: string } = {},
) {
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
        : {
            jsonrpc: "2.0",
            id: message.id,
            error: { code: -32601, message: "Not supported" },
          };
    const sent = await request(slug, {
      headers: headers(),
      body: JSON.stringify(reply),
      fallback: "model",
    }).catch(() => null);
    await sent?.response.body?.cancel().catch(() => {});
    sent?.done();
  }

  /**
   * One message to Executor and its answer. `write`: the message makes the app do something (the call with the file, an approval's
   * answer), so a failure once it may have reached Executor says it may have been done, never "try again" (#339 review: a slow
   * upload made a sent file look unanswered, and the bot sent it twice).
   */
  async function rpc(
    method: string,
    params: Json,
    { notify = false, write = false, ...how }: { notify?: boolean; write?: boolean } & CallHow = {},
  ): Promise<Json | undefined> {
    const own = notify ? undefined : ++next;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
      ...(own === undefined ? {} : { id: own }),
    });
    const upload = Math.ceil((Buffer.byteLength(body) / UPLOAD_BYTES_PER_SECOND) * 1000);
    let sent: Awaited<ReturnType<Request>>;
    try {
      sent = await request(slug, {
        headers: headers(),
        body,
        fallback: "model",
        timeoutMs: answerMs + upload,
        ...how,
      });
    } catch (error) {
      if (write && (error as { unanswered?: boolean }).unanswered) throw refusal(MAYBE_SENT);
      throw error;
    }
    const { response, done } = sent;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      done();
    }, callMs + upload);
    try {
      if (response.status === 404 && id) throw refusal("Executor forgot this session. Send the file again.");
      if (write && response.status >= 500) throw refusal(MAYBE_SENT);
      if (!response.ok) throw refusal(`Executor refused the request (${response.status}).`);
      id = response.headers.get("mcp-session-id") ?? id;
      if (notify || !response.body) return undefined;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const sse = !/application\/json/i.test(response.headers.get("content-type") ?? "");
      // SSE: the text not yet split into events, line ends made \n as it comes (a \r at a chunk's end waits for the next one).
      let buffered = "";
      let carry = "";
      let size = 0;
      for (;;) {
        const { value, done: ended } = await reader.read();
        if (value) {
          size += value.length;
          if (size > MAX_ANSWER_BYTES) throw refusal("Executor's answer was too long.");
        }
        let chunk = carry + (value ? decoder.decode(value, { stream: true }) : "") + (ended ? decoder.decode() : "");
        if (!sse) {
          buffered += chunk;
          if (ended) break;
          continue;
        }
        carry = !ended && chunk.endsWith("\r") ? "\r" : "";
        if (carry) chunk = chunk.slice(0, -1);
        // Only the new text is searched, from just before it (an event's end may straddle two chunks).
        const from = Math.max(0, buffered.length - 1);
        buffered += chunk.replace(/\r\n?/g, "\n");
        let cut = buffered.indexOf("\n\n", from);
        let start = 0;
        while (cut !== -1) {
          const event = buffered.slice(start, cut);
          start = cut + 2;
          const data = event
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).replace(/^ /, ""))
            .join("\n");
          if (data) {
            let parsed: unknown;
            try {
              parsed = JSON.parse(data);
            } catch {
              parsed = null;
            }
            if (object(parsed)) {
              if (parsed.id === own && ("result" in parsed || "error" in parsed)) {
                await reader.cancel().catch(() => {});
                return parsed;
              }
              if (typeof parsed.method === "string" && parsed.id !== undefined) void answer(parsed);
            }
          }
          cut = buffered.indexOf("\n\n", start);
        }
        buffered = buffered.slice(start);
        if (ended) break;
      }
      if (sse) throw refusal(write ? MAYBE_SENT : "Executor ended the answer without a result.");
      const parsed = JSON.parse(buffered);
      if (!object(parsed)) throw refusal("Executor's answer couldn't be read.");
      return parsed;
    } catch (error) {
      if ((error as { refusal?: boolean }).refusal) throw error;
      if (write) throw refusal(MAYBE_SENT);
      throw refusal(late ? "Executor took too long to answer." : "Executor's answer couldn't be read.");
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
        clientInfo: { name: client, version: "1" },
      });
      if (!object(hello?.result)) throw refusal("Executor didn't start a session.");
      if (typeof hello.result.protocolVersion === "string") version = hello.result.protocolVersion;
      await rpc("notifications/initialized", {}, { notify: true });
    },
    /** One of Executor's tools (a write, `call` or `resume`, unless said); its result, or a refusal with Executor's words, scrubbed. */
    async tool(
      name: string,
      args: Json,
      scrub: Scrub,
      { write = true, ...how }: { write?: boolean } & CallHow = {},
    ): Promise<Json> {
      const reply = await rpc("tools/call", { name, arguments: args }, { write, ...how });
      if (!reply || object(reply.error)) {
        const reason = object(reply?.error) ? scrub.text(String(reply.error.message ?? "")).slice(0, 500) : "";
        throw refusal(`Executor refused ${name}${reason ? `: ${reason}` : "."}`);
      }
      const result = object(reply.result) ? reply.result : {};
      const content = Array.isArray(result.content) ? result.content : [];
      const said = content.find((part): part is { type: "text"; text: string } => part?.type === "text")?.text ?? "";
      if (result.isError) throw refusal(`Executor: ${scrub.text(said) || "the call failed."}`);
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
      const sent = await request(slug, {
        method: "DELETE",
        headers: headers(),
        fallback: "model",
      }).catch(() => null);
      await sent?.response.body?.cancel().catch(() => {});
      sent?.done();
    },
  };
}
type Session = ReturnType<typeof executorSession>;
type Sent = {
  name: string;
  size: number;
  sha256: string;
  md5: string;
  head: string;
};
type Waiting = {
  slug: string;
  session: Session;
  generation: string;
  /** The file, and the start of its content as it was put in (an answer that repeats it has it cut out, #339 review). */
  file: Sent;
  timer: ReturnType<typeof setTimeout>;
};
const markerOf = (file: Sent) => `<file: ${file.name}, ${file.size} bytes, sha256 ${file.sha256}>`;

/** The app's answer inside Executor's `call` result, where Drive puts its checksums. */
export function appValue(result: Json): Json | null {
  const execution = object(result.execution) ? result.execution : null;
  const item = execution && object(execution.value) ? execution.value : null;
  return item && object(item.value) ? item.value : null;
}

export function createSendFileTools(deps: SendFileDeps): ExtraTools & { forget(slug?: string): void } {
  const max = deps.maxBytes ?? MAX_FILE_BYTES;
  const ttl = deps.approvalTtlMs ?? APPROVAL_TTL_MS;
  const log = deps.log ?? (() => {});
  const waiting = new Map<string, Waiting>();
  /** Files being sent now, by bot (`MAX_SENDING_PER_BOT`). */
  const sending = new Map<string, number>();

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
  async function settle(slug: string, session: Session, result: Json, file: Sent, scrub: Scrub): Promise<ToolResult> {
    const sent = { name: file.name, size: file.size, sha256: file.sha256 };
    if (result.status === "approval-required" && typeof result.requestId === "string") {
      keep(result.requestId, {
        slug,
        session,
        generation: deps.generation(slug),
        file,
      });
      return json({
        status: "approval-required",
        requestId: result.requestId,
        invocation: scrub.capped(result.invocation),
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
    const scrubbed = scrub.capped(result);
    const answer = typeof scrubbed === "string" ? scrubbed : JSON.stringify(scrubbed);
    const body = {
      status: result.status ?? null,
      ok,
      checksum,
      file: sent,
      executor: answer,
    };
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
    const { input, content } = fillMarks(args.input, file);
    const accountId = text(args.accountId);
    const calls = {
      path: toolPath,
      input: { ...(accountId ? { accountId } : {}), input },
    };
    // The message Executor gets must fit the proxy's body; what doesn't is refused here, before anything is sent.
    const size = Buffer.byteLength(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "call", arguments: { calls } },
      }),
    );
    if (size > MAX_BODY)
      return fail(
        `With the file in, the call is ${(size / (1 << 20)).toFixed(1)} MB and Executor takes ${MAX_BODY >> 20} MB: send a smaller file (about 5 MB as base64, 4 MB with the email mark).`,
      );
    const sent: Sent = {
      name,
      size: bytes.length,
      sha256: file.sha256,
      md5: file.md5,
      head: content.slice(0, 64),
    };
    const scrub = scrubber(content, markerOf(sent));
    const session = executorSession(deps.request, slug, {
      answerMs: deps.answerTimeoutMs,
      callMs: deps.callTimeoutMs,
    });
    try {
      await session.open();
      const result = await session.tool("call", { calls }, scrub);
      log(`${slug}: executor_send_file ${toolPath} ${bytes.length} bytes`);
      return await settle(slug, session, result, sent, scrub);
    } catch (error) {
      void session.close();
      throw Object.assign(new Error(scrub.text(String((error as Error)?.message ?? ""))), {
        refusal: (error as { refusal?: boolean })?.refusal,
      });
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
    const scrub = scrubber("", markerOf(entry.file), entry.file.head);
    try {
      const result = await entry.session.tool("resume", { requestId, response: { action, content: {} } }, scrub);
      log(`${slug}: executor_send_file_resume ${action}`);
      return await settle(slug, entry.session, result, entry.file, scrub);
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
      const slug = context.auth.botSlug;
      const now = sending.get(slug) ?? 0;
      if (now >= MAX_SENDING_PER_BOT)
        return fail(`You are sending ${now} files already. Wait for one to finish, then send this one.`);
      sending.set(slug, now + 1);
      try {
        // (#62) A Never rule on Executor (or on this tool, or the bot server) holds here too, whatever T3 asks about.
        const never = deps.rules ? neverSendsFile(await deps.rules(slug)) : null;
        if (never) return fail("A Never rule stops this: Executor isn't allowed for you. Ask the person to change it.");
        return name === "executor_send_file" ? await send(slug, args) : await resume(slug, args);
      } catch (error) {
        const message = (error as { message?: unknown })?.message;
        return fail(typeof message === "string" && message ? message : "The file couldn't be sent.");
      } finally {
        const left = (sending.get(slug) ?? 1) - 1;
        if (left > 0) sending.set(slug, left);
        else sending.delete(slug);
      }
    },
    /** Forgets the approvals waiting (all, or one bot's), ending their sessions. */
    forget(slug?: string) {
      for (const [requestId, entry] of waiting) if (slug === undefined || entry.slug === slug) drop(requestId);
    },
  };
}
