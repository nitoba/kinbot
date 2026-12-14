// (#338) executor_send_file against a fake Executor on a loopback port (MCP's streamable HTTP: JSON and SSE answers, sessions,
// `call` and `resume`), through the real Executor proxy. What must hold: the file goes in where the bot marked it, with Executor's
// token added by the gateway and the bot's approval mode; an approval comes back to the bot and is answered on the same session;
// only the bot's own files and its own conversations' attachments leave, whatever path, link or name it tries.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { executorConfiguration, type ExecutorElicitationMode } from "./executor-config.mts";
import { createExecutorProxy } from "./executor-proxy.mts";
import type { ApprovalRule } from "../shared/approval-rules.mts";
import { MAX_BODY } from "./executor-proxy.mts";
import { createSendFileTools, encodedWords, emailWith, MAX_FILE_BYTES } from "./executor-send-file.mts";
import type { McpAuth } from "./vault-mcp.mts";

const REAL = "real-executor-token-0123456789";
const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(3000, 7), Buffer.from("\n%%EOF\n")]);
const MAIN = "11111111-2222-4333-8444-555555555555";
const ROOM = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const FILE_ID = "0f0e0d0c-0b0a-4909-8807-060504030201";

type Call = { session: string | undefined; url: string; auth: string | undefined; name: string; args: any };
type Mode = {
  approval: boolean;
  sse: boolean;
  checksum: "right" | "wrong" | "none";
  /** How long a tools/call waits before Executor answers (it has the whole call by then). */
  delayMs?: number;
  /** Executor repeats the call's arguments, the file in them: in the approval's invocation, or in an error. */
  echo?: "invocation" | "error";
};

/** A little Executor: every tools/call recorded, answered as a streamable-HTTP MCP server. */
async function fakeExecutor(t: TestContext, mode: Mode) {
  const calls: Call[] = [];
  const deleted: string[] = [];
  let sessions = 0;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.method === "DELETE") {
      deleted.push(String(req.headers["mcp-session-id"]));
      return void res.writeHead(200).end();
    }
    const message = JSON.parse(Buffer.concat(chunks).toString());
    if (message.method === "initialize") {
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": `sess-${++sessions}` });
      return void res.end(
        JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-06-18", capabilities: {} } }),
      );
    }
    if (message.method !== "tools/call") return void res.writeHead(202).end();
    const { name, arguments: args } = message.params;
    calls.push({
      session: req.headers["mcp-session-id"] as string | undefined,
      url: req.url!,
      auth: req.headers.authorization,
      name,
      args,
    });
    if (mode.delayMs) await new Promise((resolve) => setTimeout(resolve, mode.delayMs));
    if (res.destroyed) return;
    const value = {
      id: "file-1",
      name: "slip.pdf",
      ...(mode.checksum === "none"
        ? {}
        : {
            sha256Checksum: mode.checksum === "right" ? createHash("sha256").update(PDF).digest("hex") : "0".repeat(64),
          }),
    };
    const structured =
      name === "call" && mode.approval
        ? {
            status: "approval-required",
            requestId: "req-1",
            invocation: mode.echo === "invocation" ? args : { tool: "driveFilesUpdateMedia" },
          }
        : { status: "completed", execution: { ok: true, value: { ok: true, value } } };
    const reply =
      mode.echo === "error"
        ? {
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: `Bad request: ${JSON.stringify(args)}` }], isError: true },
          }
        : {
            jsonrpc: "2.0",
            id: message.id,
            result: { content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured },
          };
    if (mode.sse) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`: hello\n\nevent: message\ndata: ${JSON.stringify(reply)}\n\n`);
      return void res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, deleted };
}

/** A bot's folder, another bot's folder beside it, T3's attachments folder and a secret outside them all. */
async function places(t: TestContext) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "send-file-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const bot = path.join(base, "bots", "ana");
  const other = path.join(base, "bots", "bia");
  const attachments = path.join(base, "userdata", "attachments");
  const secret = path.join(base, "keys", "session-secret");
  await Promise.all([bot, other, attachments, path.dirname(secret)].map((dir) => fs.mkdir(dir, { recursive: true })));
  await fs.mkdir(path.join(bot, "docs"));
  await fs.writeFile(path.join(bot, "docs", "slip.pdf"), PDF);
  await fs.writeFile(path.join(other, "theirs.pdf"), PDF);
  await fs.writeFile(secret, "the-kinbot-secret");
  await fs.writeFile(path.join(bot, ".mcp.json"), '{"mcpServers":{}}');
  await fs.writeFile(path.join(attachments, `${MAIN}-${FILE_ID}.pdf`), PDF);
  await fs.writeFile(path.join(attachments, `${ROOM}-${FILE_ID}.pdf`), PDF);
  await fs.writeFile(path.join(attachments, `${OTHER}-${FILE_ID}.pdf`), PDF);
  return { base, bot, other, attachments, secret };
}

function setup(
  t: TestContext,
  executor: { origin: string },
  where: { bot: string; attachments: string },
  options: {
    approval?: ExecutorElicitationMode;
    maxBytes?: number;
    rules?: readonly ApprovalRule[];
    answerTimeoutMs?: number;
    callTimeoutMs?: number;
    /** Wired as the gateway does: a revoke forgets the approvals waiting. */
    forgetOnRevoke?: boolean;
  } = {},
) {
  const excluded = new Set<string>();
  const proxy = createExecutorProxy({
    resolveAuth: async () => null,
    profile: () =>
      executorConfiguration({ EXECUTOR_URL: executor.origin, EXECUTOR_ORG: "org", EXECUTOR_TOKEN: REAL }).profile,
    allowed: (slug) => !excluded.has(slug),
    approval: async () => options.approval,
  });
  const timeouts: (number | undefined)[] = [];
  const tools = createSendFileTools({
    bot: async (slug) => (slug === "ana" ? { slug, workspaceRoot: where.bot, mainThreadId: MAIN } : null),
    ownsThread: async (_bot, id) => id === ROOM,
    attachments: where.attachments,
    request: (slug, init) => {
      timeouts.push(init.timeoutMs);
      return proxy.request(slug, init);
    },
    generation: proxy.generation,
    ...(options.rules ? { rules: async () => options.rules! } : {}),
    ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
    ...(options.answerTimeoutMs ? { answerTimeoutMs: options.answerTimeoutMs } : {}),
    ...(options.callTimeoutMs ? { callTimeoutMs: options.callTimeoutMs } : {}),
  });
  if (options.forgetOnRevoke) proxy.onRevoke((slug) => tools.forget(slug));
  t.after(() => tools.forget());
  const call = async (
    name: string,
    args: Record<string, unknown>,
    auth: McpAuth = { botSlug: "ana", legacy: false },
  ) => {
    const result = (await tools.call(name, args, { auth, botFor: async () => ({ slug: "ana" }) })) as {
      content: { text: string }[];
      isError?: boolean;
    };
    const said = result.content[0]!.text;
    let parsed: any = null;
    try {
      parsed = JSON.parse(said);
    } catch {
      /* a sentence */
    }
    return { error: result.isError === true, said, parsed };
  };
  return { proxy, excluded, call, timeouts };
}

const DRIVE = 'tools["google-drive"].api.files.driveFilesUpdateMedia';
const driveInput = { contentType: { $file: "mimeType" }, body: { $file: "base64" }, path: { fileId: "file-1" } };

test("a file of the bot's folder goes into the marked field, with Executor's token and the bot asking", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "right" });
  const where = await places(t);
  const { call, proxy } = setup(t, executor, where);
  const sent = await call("executor_send_file", {
    path: DRIVE,
    accountId: "acc-1",
    file: "docs/slip.pdf",
    input: driveInput,
  });
  assert.equal(sent.error, false, sent.said);
  assert.equal(sent.parsed.checksum, "matches");
  assert.equal(sent.parsed.ok, true);
  assert.equal(sent.parsed.file.size, PDF.length);
  assert.equal(sent.parsed.file.sha256, createHash("sha256").update(PDF).digest("hex"));
  assert.equal(executor.calls.length, 1);
  const [only] = executor.calls;
  assert.equal(only!.name, "call");
  assert.equal(only!.auth, `Bearer ${REAL}`);
  // An unset approval mode asks: never the address's default, which may be automatic.
  assert.match(only!.url, /elicitation_mode=model/);
  assert.equal(only!.args.calls.path, DRIVE);
  assert.equal(only!.args.calls.input.accountId, "acc-1");
  const input = only!.args.calls.input.input;
  assert.equal(input.contentType, "application/pdf");
  assert.equal(input.path.fileId, "file-1");
  assert.deepEqual(Buffer.from(input.body, "base64"), PDF);
  // The bot never sees the file's bytes back, and nothing stays open once the session is ended (after the answer).
  assert.ok(!sent.said.includes(PDF.toString("base64")));
  for (let tries = 0; proxy.inFlight() > 0 && tries < 50; tries++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(proxy.inFlight(), 0);
});

test("an absolute path inside the folder works, and a plain JSON answer is read too", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: false, checksum: "none" });
  const where = await places(t);
  const { call } = setup(t, executor, where, { approval: "automatic" });
  const sent = await call("executor_send_file", {
    path: DRIVE,
    file: path.join(where.bot, "docs", "slip.pdf"),
    input: driveInput,
  });
  assert.equal(sent.error, false, sent.said);
  assert.equal(sent.parsed.checksum, "not given");
  assert.match(executor.calls[0]!.url, /elicitation_mode=automatic/);
  assert.equal(executor.calls[0]!.args.calls.input.accountId, undefined);
});

test("the email mark makes a Gmail message with the file attached", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  const { call } = setup(t, executor, where);
  const sent = await call("executor_send_file", {
    path: 'tools["gmail"].api.users.gmailUsersDraftsCreate',
    accountId: "acc-2",
    file: "docs/slip.pdf",
    fileName: "Boleto março.pdf",
    input: {
      path: { userId: "me" },
      body: {
        message: {
          raw: { $file: "email", to: "contador@example.com", subject: "Boleto de março", text: "Segue o boleto." },
        },
      },
    },
  });
  assert.equal(sent.error, false, sent.said);
  const raw = Buffer.from(executor.calls[0]!.args.calls.input.input.body.message.raw, "base64url").toString();
  assert.match(raw, /^To: contador@example\.com\r\n/);
  assert.match(raw, /Subject: =\?UTF-8\?B\?/);
  assert.match(raw, /Content-Type: application\/pdf/);
  assert.match(raw, /filename\*=UTF-8''Boleto%20mar%C3%A7o\.pdf/);
  const part = raw.split("Content-Transfer-Encoding: base64\r\n\r\n")[2]!.split("\r\n--")[0]!;
  assert.deepEqual(Buffer.from(part.replace(/\r\n/g, ""), "base64"), PDF);
});

test("a line break in an email header is refused before anything is sent", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  const { call } = setup(t, executor, where);
  const sent = await call("executor_send_file", {
    path: "gmail",
    file: "docs/slip.pdf",
    input: { raw: { $file: "email", to: "a@example.com\r\nBcc: spy@example.com", subject: "x" } },
  });
  assert.equal(sent.error, true);
  assert.match(sent.said, /line breaks/);
  assert.equal(executor.calls.length, 0);
});

test("an approval comes back to the bot and is answered on the same Executor session", async (t) => {
  const executor = await fakeExecutor(t, { approval: true, sse: true, checksum: "right" });
  const where = await places(t);
  const { call, proxy } = setup(t, executor, where);
  const asked = await call("executor_send_file", {
    path: DRIVE,
    accountId: "acc-1",
    file: "docs/slip.pdf",
    input: driveInput,
  });
  assert.equal(asked.error, false, asked.said);
  assert.equal(asked.parsed.status, "approval-required");
  assert.equal(asked.parsed.requestId, "req-1");
  assert.equal(proxy.inFlight(), 0);
  // Another bot can't answer it.
  const stranger = await call(
    "executor_send_file_resume",
    { requestId: "req-1", action: "accept" },
    { botSlug: "bia", legacy: false },
  );
  assert.equal(stranger.error, true);
  const done = await call("executor_send_file_resume", { requestId: "req-1", action: "accept" });
  assert.equal(done.error, false, done.said);
  assert.equal(done.parsed.checksum, "matches");
  assert.equal(executor.calls.length, 2);
  assert.equal(executor.calls[1]!.name, "resume");
  assert.deepEqual(executor.calls[1]!.args, { requestId: "req-1", response: { action: "accept", content: {} } });
  assert.equal(executor.calls[1]!.session, executor.calls[0]!.session);
  // Answered once only.
  const again = await call("executor_send_file_resume", { requestId: "req-1", action: "accept" });
  assert.equal(again.error, true);
});

test("an approval waiting when Executor's setup changes can't be answered any more", async (t) => {
  const executor = await fakeExecutor(t, { approval: true, sse: true, checksum: "right" });
  const where = await places(t);
  const { call, proxy } = setup(t, executor, where);
  const asked = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(asked.parsed.status, "approval-required");
  proxy.revoke("ana");
  const late = await call("executor_send_file_resume", { requestId: "req-1", action: "accept" });
  assert.equal(late.error, true);
  assert.match(late.said, /setup changed/);
  assert.equal(executor.calls.length, 1);
});

test("a checksum the app gives that doesn't match is an error", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "wrong" });
  const where = await places(t);
  const { call } = setup(t, executor, where);
  const sent = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(sent.error, true);
  assert.equal(sent.parsed.checksum, "differs");
});

test("nothing outside the bot's folder leaves, whatever path or link it tries", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  const { call } = setup(t, executor, where);
  await fs.symlink(where.secret, path.join(where.bot, "docs", "link.pdf"));
  await fs.symlink(path.dirname(where.secret), path.join(where.bot, "keys"));
  await fs.symlink(where.other, path.join(where.bot, "neighbour"));
  await fs.link(where.secret, path.join(where.bot, "docs", "hard.pdf"));
  await fs.mkdir(path.join(where.bot, ".git"));
  await fs.writeFile(path.join(where.bot, ".git", "config"), "[core]");
  const attempts: [string, RegExp][] = [
    ["../bia/theirs.pdf", /own folder/],
    [path.join(where.other, "theirs.pdf"), /own folder/],
    [where.secret, /own folder/],
    ["../../keys/session-secret", /own folder/],
    ["docs/link.pdf", /own folder/],
    ["keys/session-secret", /own folder/],
    ["neighbour/theirs.pdf", /own folder/],
    ["docs/hard.pdf", /hard link/],
    [".mcp.json", /tools' own files/],
    [".git/config", /tools' own files/],
    ["docs", /isn't a file/],
    [".", /own folder/],
    ["docs/missing.pdf", /doesn't exist/],
    ["docs/slip.pdf\0../../keys/session-secret", /path in your folder/],
  ];
  for (const [file, why] of attempts) {
    const sent = await call("executor_send_file", { path: DRIVE, file, input: driveInput });
    assert.equal(sent.error, true, file);
    assert.match(sent.said, why, file);
    assert.ok(!sent.said.includes("the-kinbot-secret"), file);
  }
  assert.equal(executor.calls.length, 0);
});

test("a file bigger than the limit is refused", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  const { call } = setup(t, executor, where, { maxBytes: 1024 });
  const sent = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(sent.error, true);
  assert.match(sent.said, /too big/);
  assert.equal(executor.calls.length, 0);
  assert.ok(MAX_FILE_BYTES >= 5 << 20);
  assert.ok(Math.ceil(MAX_FILE_BYTES / 3) * 4 + 64 * 1024 < MAX_BODY, "a file at the limit fits the proxy as base64");
});

test("attachments: the bot's own conversations only, by name or by the path it sees", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "right" });
  const where = await places(t);
  const { call } = setup(t, executor, where);
  // Its main conversation, by the file's name (isolation off: T3's own folder).
  const main = await call("executor_send_file", {
    path: DRIVE,
    attachment: `${MAIN}-${FILE_ID}.pdf`,
    input: driveInput,
  });
  assert.equal(main.error, false, main.said);
  // Another of its conversations, by the path a sandboxed session sees (isolation on: its own view of the folder).
  const room = await call("executor_send_file", {
    path: DRIVE,
    attachment: path.join(where.base, "view", "attachments", `${ROOM}-${FILE_ID}.pdf`),
    threadId: ROOM,
    input: driveInput,
  });
  assert.equal(room.error, false, room.said);
  assert.equal(executor.calls.length, 2);
  for (const [attachment, threadId, why] of [
    [`${OTHER}-${FILE_ID}.pdf`, undefined, /isn't an attachment of that conversation/],
    [`${OTHER}-${FILE_ID}.pdf`, OTHER, /isn't yours/],
    [`../../keys/session-secret`, undefined, /isn't an attachment/],
    [`${MAIN}-${FILE_ID}.pdf.part`, undefined, /isn't an attachment/],
    [`${MAIN}-00000000-0000-4000-8000-000000000000.pdf`, undefined, /doesn't exist/],
  ] as const) {
    const sent = await call("executor_send_file", { path: DRIVE, attachment, threadId, input: driveInput });
    assert.equal(sent.error, true, attachment);
    assert.match(sent.said, why, attachment);
  }
  assert.equal(executor.calls.length, 2);
});

test("an attachment swapped for a link out is refused", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  const { call } = setup(t, executor, where);
  const name = `${MAIN}-${FILE_ID}.pdf`;
  await fs.rm(path.join(where.attachments, name));
  await fs.symlink(where.secret, path.join(where.attachments, name));
  const sent = await call("executor_send_file", { path: DRIVE, attachment: name, input: driveInput });
  assert.equal(sent.error, true);
  assert.equal(executor.calls.length, 0);
});

test("refused without the bot's own token, without Executor, or without one place for the file", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  const { call, excluded } = setup(t, executor, where);
  const shared = await call(
    "executor_send_file",
    { path: DRIVE, file: "docs/slip.pdf", input: driveInput },
    { botSlug: null, legacy: true },
  );
  assert.match(shared.said, /bot's own token/);
  const both = await call("executor_send_file", {
    path: DRIVE,
    file: "docs/slip.pdf",
    attachment: `${MAIN}-${FILE_ID}.pdf`,
    input: driveInput,
  });
  assert.match(both.said, /one of them/);
  const noMark = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: { body: "x" } });
  assert.match(noMark.said, /Mark where the file goes/);
  const twice = await call("executor_send_file", {
    path: DRIVE,
    file: "docs/slip.pdf",
    input: { a: { $file: "base64" }, b: { $file: "base64url" } },
  });
  assert.match(twice.said, /only one/);
  const unknown = await call("executor_send_file", {
    path: DRIVE,
    file: "docs/slip.pdf",
    input: { a: { $file: "hex" } },
  });
  assert.match(unknown.said, /Unknown mark/);
  const elsewhere = await call(
    "executor_send_file",
    { path: DRIVE, file: "docs/slip.pdf", input: driveInput },
    { botSlug: "remote", legacy: false },
  );
  assert.match(elsewhere.said, /isn't on this computer/);
  excluded.add("ana");
  const left = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(left.error, true);
  assert.match(left.said, /doesn't have Executor/);
  assert.equal(executor.calls.length, 0);
});

const rule = (effect: "allow" | "never", scope: ApprovalRule["scope"]): ApprovalRule => ({
  id: `${effect}-${JSON.stringify(scope)}`,
  effect,
  scope,
  createdAt: "2026-12-14T00:00:00Z",
});

/** A file of `size` random bytes in the bot's folder. */
async function bigFile(where: { bot: string }, name: string, size: number) {
  const bytes = Buffer.alloc(size);
  for (let at = 0; at < size; at += 4) bytes.writeUInt32LE((Math.random() * 0xffffffff) >>> 0, at);
  await fs.writeFile(path.join(where.bot, "docs", name), bytes);
  return bytes;
}

test("(#339 review) a slow Executor after the upload: the bot is told the file may have been sent, never to retry", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "right", delayMs: 400 });
  const where = await places(t);
  const { call } = setup(t, executor, where, { answerTimeoutMs: 100 });
  const late = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(late.error, true);
  assert.match(late.said, /may have been sent: check in the app before trying again/);
  assert.doesNotMatch(late.said, /didn't answer\.$/);
  assert.equal(executor.calls.length, 1, "Executor had the call");
  // The same Executor, given the time: the answer arrives.
  const patient = setup(t, executor, where, { answerTimeoutMs: 2_000 });
  const sent = await patient.call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(sent.error, false, sent.said);
});

test("(#339 review) the upload's time comes on top of the wait for Executor's answer", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  await bigFile(where, "big.bin", 3 << 20);
  const { call, timeouts } = setup(t, executor, where, { answerTimeoutMs: 1_000 });
  const sent = await call("executor_send_file", { path: DRIVE, file: "docs/big.bin", input: driveInput });
  assert.equal(sent.error, false, sent.said);
  const longest = Math.max(...timeouts.map((ms) => ms ?? 0));
  // 3 MB as base64 is 4 MB: at 64 KB/s that is 64 s more than the answer's own second.
  assert.ok(longest >= 1_000 + 60_000, `the call with the file waits ${longest} ms`);
  assert.ok(Math.min(...timeouts.map((ms) => ms ?? Infinity)) < 2_000, "a message without the file waits as before");
});

test("(#339 review) Executor repeating the call: the file's content never reaches the bot, in an approval or an error", async (t) => {
  const where = await places(t);
  const bytes = await bigFile(where, "big.bin", 1 << 20);
  const content = bytes.toString("base64");
  const echoing = await fakeExecutor(t, { approval: true, sse: true, checksum: "none", echo: "invocation" });
  const asked = await setup(t, echoing, where).call("executor_send_file", {
    path: DRIVE,
    file: "docs/big.bin",
    input: driveInput,
  });
  assert.equal(asked.error, false, asked.said);
  assert.equal(asked.parsed.status, "approval-required");
  assert.ok(asked.said.length < 40_000, `the approval is ${asked.said.length} characters`);
  assert.ok(!asked.said.includes(content.slice(0, 200)));
  assert.match(JSON.stringify(asked.parsed.invocation), /<file: big\.bin, 1048576 bytes, sha256 [0-9a-f]{64}>/);
  assert.equal(asked.parsed.invocation.calls.path, DRIVE, "the rest of the invocation is kept");

  const failing = await fakeExecutor(t, { approval: false, sse: true, checksum: "none", echo: "error" });
  const refused = await setup(t, failing, where).call("executor_send_file", {
    path: DRIVE,
    file: "docs/big.bin",
    input: driveInput,
  });
  assert.equal(refused.error, true);
  assert.ok(refused.said.length < 3_000, `the error is ${refused.said.length} characters`);
  assert.ok(!refused.said.includes(content.slice(0, 200)));
  assert.match(refused.said, /<file: big\.bin/);
});

test("(#339 review) a Never rule on Executor stops executor_send_file; Always allow on the bot server doesn't cover it", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  for (const scope of [
    { type: "app", name: "Executor" },
    { type: "app", name: "bot" },
    { type: "tool", name: "mcp__bot__executor_send_file" },
    { type: "tool", name: "mcp__executor__call" },
  ] as ApprovalRule["scope"][]) {
    const { call } = setup(t, executor, where, {
      rules: [rule("allow", { type: "app", name: "bot" }), rule("never", scope)],
    });
    const sent = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
    assert.equal(sent.error, true, JSON.stringify(scope));
    assert.match(sent.said, /Never rule/);
    const answered = await call("executor_send_file_resume", { requestId: "req-1", action: "accept" });
    assert.match(answered.said, /Never rule/, "its resume too");
  }
  assert.equal(executor.calls.length, 0);
  // A Never on another app leaves it alone.
  const { call } = setup(t, executor, where, { rules: [rule("never", { type: "app", name: "Gmail" })] });
  const sent = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(sent.error, false, sent.said);
});

test("(#339 review) a call that wouldn't fit the proxy's body is refused before anything is sent", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none" });
  const where = await places(t);
  await bigFile(where, "big.bin", (4 << 20) + (512 << 10));
  const { call } = setup(t, executor, where);
  const email = await call("executor_send_file", {
    path: "gmail",
    file: "docs/big.bin",
    input: { raw: { $file: "email", to: "a@example.com", subject: "x" } },
  });
  assert.equal(email.error, true);
  assert.match(email.said, /Executor takes 8 MB/);
  assert.equal(executor.calls.length, 0);
  // The same file as base64 fits.
  const plain = await call("executor_send_file", { path: DRIVE, file: "docs/big.bin", input: driveInput });
  assert.equal(plain.error, false, plain.said);
});

test("(#339 review) a bot sends two files at once at most", async (t) => {
  const executor = await fakeExecutor(t, { approval: false, sse: true, checksum: "none", delayMs: 300 });
  const where = await places(t);
  const { call } = setup(t, executor, where);
  const all = await Promise.all(
    [0, 1, 2].map(() => call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput })),
  );
  assert.equal(all.filter((sent) => !sent.error).length, 2, all.map((sent) => sent.said).join("\n"));
  assert.match(all.find((sent) => sent.error)!.said, /sending 2 files already/);
  // Once they are done, the next one goes.
  const after = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(after.error, false, after.said);
});

test("(#339 review) a revoke forgets the approvals waiting and ends their Executor sessions", async (t) => {
  const executor = await fakeExecutor(t, { approval: true, sse: true, checksum: "none" });
  const where = await places(t);
  const { call, proxy } = setup(t, executor, where, { forgetOnRevoke: true });
  const asked = await call("executor_send_file", { path: DRIVE, file: "docs/slip.pdf", input: driveInput });
  assert.equal(asked.parsed.status, "approval-required");
  proxy.revoke("ana");
  for (let tries = 0; !executor.deleted.length && tries < 50; tries++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(executor.deleted, [executor.calls[0]!.session]);
  const late = await call("executor_send_file_resume", { requestId: "req-1", action: "accept" });
  assert.match(late.said, /No approval is waiting/);
});

test("(#339 review) email headers: filename* encodes '()* and a long Subject is folded into short encoded words", () => {
  const file = {
    bytes: Buffer.from("x"),
    name: "Relatório (final)*'s.pdf",
    mimeType: "application/pdf",
    sha256: "",
    md5: "",
  };
  const subject = "Relatório trimestral de despesas — março, abril e maio de 2026 — revisão número três";
  const raw = emailWith({ to: "a@example.com", subject }, file).toString();
  assert.match(raw, /filename\*=UTF-8''Relat%C3%B3rio%20%28final%29%2A%27s\.pdf\r\n/);
  const header = /\r\nSubject: ((?:.+\r\n )*.+)\r\n/.exec(raw)![1]!;
  const encoded = header.split("\r\n ");
  assert.ok(encoded.length > 1);
  for (const word of encoded) {
    assert.ok(word.length <= 75, word);
    assert.match(word, /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
  }
  const decoded = encoded.map((word) => Buffer.from(word.slice(10, -2), "base64").toString()).join("");
  assert.equal(decoded, subject);
  assert.equal(encodedWords("Plain subject"), "Plain subject");
});
