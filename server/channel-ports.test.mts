// (#74) The chat channels' gateway side: the ports the hub uses (a message sent inside the bot's access queue as the
// owner's own, a file uploaded to the bot's machine, a voice note written down by this computer's T3) and the CLI's
// request through the keys' folder, answered by the running gateway.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { translate, type MessageKey, type Params } from "../shared/i18n/index.mts";
import { channelsCommand } from "./channel-cli.mts";
import { createTelegramConfig, requestFile, takeRequest } from "./channel-config.mts";
import { createChannelPorts } from "./channel-ports.mts";
import { createTelegramService } from "./channel-service.mts";
import { createChannelStore } from "./channel-store.mts";
import { createChannelHub } from "./channels.mts";
import { createDatabase } from "./db.mts";

const say = (key: MessageKey, params?: Params) => translate("en", key, params);

async function folder(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "kinbot-channel-ports-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** T3's two HTTP routes the ports use, recording what reached them. */
async function fakeT3(t: TestContext) {
  const seen: { path: string; auth: string | undefined; type: string | undefined; body: Buffer }[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    seen.push({
      path: req.url ?? "",
      auth: req.headers.authorization,
      type: req.headers["content-type"],
      body: Buffer.concat(chunks),
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(req.url === "/api/voice/transcribe" ? { text: " lights on " } : { ok: true }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { seen, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

function ports(baseUrl: string, extra: Partial<Parameters<typeof createChannelPorts>[0]> = {}) {
  const calls: { env: string | null; kind: string; body: Record<string, unknown> }[] = [];
  const access: string[] = [];
  const made = createChannelPorts({
    listBots: async () => [
      { slug: "atlas", name: "Atlas", mainThreadId: "thread-atlas", primary: true },
      { slug: "ghost", name: "Ghost", mainThreadId: "thread-ghost", hidden: true },
      { slug: "fresh", name: "Fresh", mainThreadId: null },
    ],
    environmentOf: async (threadId) => (threadId === "thread-atlas" ? "env-mac" : null),
    pool: {
      call: async <T,>(env: string | null, tag: string, payload: object) => {
        calls.push({ env, kind: tag, body: payload as Record<string, unknown> });
        return (
          tag === "attachments.createUploadUrl"
            ? { attachmentId: "att-1", relativeUrl: "/api/attachments/att-1" }
            : null
        ) as T;
      },
      dispatch: async (env, command) => {
        calls.push({ env, kind: "dispatch", body: command as Record<string, unknown> });
      },
    },
    target: async (env) => ({ baseUrl, token: env ? `token-${env}` : "token-local" }),
    withAccess: async (slug, threadId, send) => {
      access.push(`${slug}:${threadId}`);
      return send("full-access");
    },
    remoteBase: async () => null,
    mask: (text) => text,
    locale: () => "pt-BR",
    t: say,
    ...extra,
  });
  return { ports: made, calls, access };
}

test("the bots a chat app reaches: not hidden, with a conversation", async () => {
  const { ports: made } = ports("http://unused");
  assert.deepEqual(await made.bots(), [{ slug: "atlas", name: "Atlas", mainThreadId: "thread-atlas", primary: true }]);
});

test("a message goes in the bot's access queue, to its machine, as the owner's own, under the same id each time", async () => {
  const { ports: made, calls, access } = ports("http://unused");
  const [atlas] = await made.bots();
  await made.dispatch(atlas!, { messageId: "m-1", text: "hello", attachments: [] });
  assert.deepEqual(access, ["atlas:thread-atlas"]);
  const sent = calls.find((call) => call.kind === "dispatch")!;
  assert.equal(sent.env, "env-mac");
  assert.equal(sent.body.type, "message.dispatch");
  assert.equal(sent.body.commandId, "m-1");
  assert.equal(sent.body.messageId, "m-1");
  assert.equal(sent.body.createdBy, "user");
  assert.deepEqual(sent.body.dispatchMode, { type: "queue_after_active" });
  await made.respond(atlas!, "thread-atlas", "req-1", "accept");
  assert.deepEqual(calls.at(-1), {
    env: "env-mac",
    kind: "dispatch",
    body: { type: "runtime-request.respond", threadId: "thread-atlas", requestId: "req-1", decision: "accept" },
  });
});

test("a file is uploaded to the bot's own machine with that machine's token", async (t) => {
  const t3 = await fakeT3(t);
  const { ports: made, calls } = ports(t3.baseUrl);
  const [atlas] = await made.bots();
  const attachment = await made.upload(atlas!, { name: "photo.jpg", mime: "image/jpeg", bytes: Buffer.from("JPEG") });
  assert.deepEqual(attachment, { type: "image", id: "att-1", name: "photo.jpg", mimeType: "image/jpeg", sizeBytes: 4 });
  assert.equal(calls[0]!.env, "env-mac");
  assert.equal(t3.seen[0]!.path, "/api/attachments/att-1");
  assert.equal(t3.seen[0]!.auth, "Bearer token-env-mac");
  assert.equal(t3.seen[0]!.body.toString(), "JPEG");
});

test("a voice note is decoded and written down by this computer's T3, in the owner's language", async (t) => {
  const root = await folder(t);
  const t3 = await fakeT3(t);
  // A stand-in for ffmpeg: it takes the audio and gives four bytes of samples.
  const ffmpeg = path.join(root, "ffmpeg");
  await writeFile(ffmpeg, "#!/bin/sh\ncat >/dev/null\nprintf 'abcd'\n");
  await chmod(ffmpeg, 0o755);
  const { ports: made } = ports(t3.baseUrl, { ffmpeg });
  assert.equal(await made.transcribe(Buffer.from("OggS"), "audio/ogg"), "lights on");
  const sent = t3.seen.find((entry) => entry.path === "/api/voice/transcribe")!;
  assert.equal(sent.auth, "Bearer token-local", "this computer's T3, never a bot's machine");
  const length = sent.body.readUInt32LE(0);
  const options = JSON.parse(sent.body.subarray(4, 4 + length).toString("utf8"));
  assert.equal(options.speechLanguage, "pt");
  assert.deepEqual(options.speechHints, ["Atlas", "Ghost", "Fresh"]);
  assert.equal(sent.body.subarray(4 + length).toString(), "abcd");

  const missing = ports(t3.baseUrl, { ffmpeg: path.join(root, "no-such-ffmpeg") }).ports;
  await assert.rejects(missing.transcribe(Buffer.from("OggS"), "audio/ogg"), /needs ffmpeg/);
});

test("the CLI's request is answered by the gateway through the keys' folder, and the token never stays there", async (t) => {
  const root = await folder(t);
  const keysDir = path.join(root, "keys");
  await mkdir(keysDir, { mode: 0o700 });
  const db = createDatabase(path.join(root, "kinbot.db"));
  t.after(() => db.close());
  const store = createChannelStore(db.raw);
  const hub = createChannelHub({
    store,
    ports: ports("http://unused").ports,
    log: () => {},
  });
  const config = createTelegramConfig({
    file: path.join(keysDir, "telegram.json"),
    keyFile: path.join(keysDir, "vault-key"),
  });
  // A Telegram that refuses every token: enough to see the request travel and the refusal come back.
  const fetch = (async () =>
    new Response(JSON.stringify({ ok: false, error_code: 401, description: "Unauthorized" }), {
      status: 401,
    })) as typeof globalThis.fetch;
  const service = createTelegramService({
    config,
    hub,
    store,
    keysDir,
    fetch,
    t: say,
    log: () => {},
    requestPollMs: 20,
  });
  await service.start();
  t.after(() => service.stop());
  const said: string[] = [];
  const io = {
    keysDir,
    ask: async () => "123456789:AAEexampleExampleExampleExample_xyz12",
    say: (line: string) => void said.push(line),
    explain: () => {},
    fail: (message: string): never => {
      throw new Error(message);
    },
    json: false,
    timeoutMs: 5_000,
  };
  await assert.rejects(channelsCommand(["telegram", "connect"], io), /refused that token/);
  await assert.rejects(
    readFile(requestFile(keysDir), "utf8"),
    { code: "ENOENT" },
    "the request with the token is gone",
  );
  await channelsCommand(["telegram", "status"], io);
  assert.deepEqual(said, ["Telegram: not connected."]);
  await assert.rejects(channelsCommand(["whatsapp", "connect"], io), /WhatsApp comes next/);
});

/** Whether ffmpeg's arguments have `word` before the input (`-i`), where it binds the input. */
const beforeInput = (list: string[], word: string) => list.slice(0, list.indexOf("-i")).includes(word);

test("ffmpeg reads only the pipe, as the one container the audio's type names; any other type never reaches it", async (t) => {
  const root = await folder(t);
  const t3 = await fakeT3(t);
  const argsFile = path.join(root, "args");
  const ffmpeg = path.join(root, "ffmpeg");
  await writeFile(ffmpeg, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\ncat >/dev/null\nprintf 'abcd'\n`);
  await chmod(ffmpeg, 0o755);
  const { ports: made } = ports(t3.baseUrl, { ffmpeg });
  const args = async () => (await readFile(argsFile, "utf8")).trim().split("\n");

  await made.transcribe(Buffer.from("OggS"), "audio/ogg");
  let seen = await args();
  assert.equal(seen[seen.indexOf("-protocol_whitelist") + 1], "pipe");
  assert.equal(seen[seen.indexOf("-f") + 1], "ogg");
  assert.ok(beforeInput(seen, "-protocol_whitelist") && beforeInput(seen, "ogg"), "both bind the input");

  await made.transcribe(Buffer.from("ID3"), "audio/mpeg");
  seen = await args();
  assert.equal(seen[seen.indexOf("-f") + 1], "mp3");

  await rm(argsFile);
  await assert.rejects(made.transcribe(Buffer.from("#EXTM3U"), "application/vnd.apple.mpegurl"), /couldn't be read/);
  await assert.rejects(made.transcribe(Buffer.from("x"), ""), /couldn't be read/);
  assert.equal(existsSync(argsFile), false, "ffmpeg never ran");
});

test("a CLI request older than a minute, or with no time, is dropped unread; a fresh one is taken", async (t) => {
  const root = await folder(t);
  const write = (body: object) => writeFile(requestFile(root), JSON.stringify(body), { mode: 0o600 });
  const token = "123456789:AAEexampleExampleExampleExample_xyz12";
  await write({ id: "old", action: "connect", token, createdAt: Date.now() - 2 * 60_000 });
  assert.equal(await takeRequest(root), null);
  assert.equal(existsSync(requestFile(root)), false, "the old request, and its token, are gone");
  await write({ id: "untimed", action: "connect", token });
  assert.equal(await takeRequest(root), null);
  await write({ id: "fresh", action: "status", createdAt: Date.now() });
  assert.deepEqual(await takeRequest(root), { id: "fresh", action: "status" });
});

// Windows has no SIGINT to send a process; the CLI's handler is the same code there.
test(
  "a CLI stopped with Ctrl+C while it waits takes its request, and the token in it, away",
  { skip: process.platform === "win32" },
  async (t) => {
    const root = await folder(t);
    // The CLI's wait, in a process of its own (Node or Bun, whichever runs the tests).
    const script = path.join(root, "ask.mts");
    await writeFile(
      script,
      `import { askGateway } from ${JSON.stringify(new URL("./channel-config.mts", import.meta.url).href)};
await askGateway(${JSON.stringify(root)}, { action: "connect", token: "123456789:AAEexampleExampleExampleExample_xyz12" }, { timeoutMs: 20000 });
`,
    );
    const child = spawn(process.execPath, [script], { stdio: "ignore" });
    t.after(() => {
      if (child.exitCode === null) child.kill("SIGKILL");
    });
    const end = Date.now() + 10_000;
    while (!existsSync(requestFile(root))) {
      if (Date.now() > end) assert.fail("the request never appeared");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
    child.kill("SIGINT");
    assert.equal(await exited, 130);
    assert.equal(existsSync(requestFile(root)), false);
  },
);
