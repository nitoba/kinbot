// (#74) The Telegram channel end to end against a fake Bot API server (real HTTP on the loopback, no network) and a fake
// T3 behind the hub's ports: pairing, strangers, routing, /bots and /use, replies, approvals, the one-time link, voice
// notes, what arrives while Kinbot is down, and long replies.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { translate, type MessageKey, type Params } from "../shared/i18n/index.mts";
import { createTelegramConfig } from "./channel-config.mts";
import { createChannelRoutes } from "./channel-routes.mts";
import { createTelegramService } from "./channel-service.mts";
import { createChannelStore } from "./channel-store.mts";
import { createChannelHub, type ChannelBot, type ChannelPorts, type ThreadProjection } from "./channels.mts";
import { createDatabase } from "./db.mts";
import { createMasker } from "./secret-mask.mts";
import { later } from "./test-cleanup.mts";

const TOKEN = "123456789:AAEexampleExampleExampleExample_xyz12";
/** Another bot's token (the owner switches bots). */
const TOKEN2 = "987123456:AAEsecondSecondSecondSecondSec_xyz34";
/** A secret the real masker knows by its shape (a GitHub token). */
const SECRET = "ghp_aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3z5A";
const OWNER = { id: 4242, first_name: "Bruno", is_bot: false };
const STRANGER = { id: 6666, first_name: "Mallory", is_bot: false };

/** A Bot API call the fake took; `sentId` is the message id a `sendMessage` got. */
type Call = { method: string; body: Record<string, any>; sentId?: number };

/** What Telegram counts of a text sent with HTML: the words once the markup is read. */
const visible = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

/** Telegram's Bot API as Kinbot uses it, in memory, with the real API's errors (a 400 and its own words). */
async function fakeTelegram(t: TestContext) {
  let updateId = 1000;
  let messageId = 10;
  let sentId = 500;
  let pressId = 0;
  const updates: Record<string, any>[] = [];
  const calls: Call[] = [];
  /** Files by their path; `size` is what Telegram says of one (it can be more than the bytes kept here). */
  const files = new Map<string, { bytes: Buffer; mime: string; size?: number }>();
  /** The longest text a message takes, as Telegram counts it (4096). */
  const limits = { text: 4096 };
  let wake: (() => void) | null = null;
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const reply = (body: unknown, status = 200) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const file = new RegExp(`^/file/bot${TOKEN}/(.+)$`).exec(url.pathname);
    if (file) {
      const found = files.get(file[1]!);
      if (!found) return reply({ ok: false }, 404);
      res.writeHead(200, { "content-type": found.mime });
      return res.end(found.bytes);
    }
    const call = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname);
    if (!call || (call[1] !== TOKEN && call[1] !== TOKEN2))
      return reply({ ok: false, error_code: 401, description: "Unauthorized" }, 401);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
    const method = call[2]!;
    calls.push({ method, body });
    if (method === "getMe")
      return reply({
        ok: true,
        result:
          call[1] === TOKEN
            ? { id: 123456789, is_bot: true, username: "kinbot_test_bot", first_name: "Kinbot" }
            : { id: 987123456, is_bot: true, username: "kinbot_other_bot", first_name: "Other" },
      });
    if (method === "getUpdates") {
      if (typeof body.offset === "number")
        while (updates.length && updates[0]!.update_id < body.offset) updates.shift();
      if (!updates.length)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, Math.min(1000, (body.timeout ?? 0) * 1000));
          wake = () => (clearTimeout(timer), resolve());
        });
      wake = null;
      return reply({ ok: true, result: updates.slice() });
    }
    if (method === "sendMessage") {
      const counted = body.parse_mode === "HTML" ? visible(String(body.text)) : String(body.text);
      if (counted.length > limits.text)
        return reply({ ok: false, error_code: 400, description: "Bad Request: message is too long" }, 400);
      calls.at(-1)!.sentId = ++sentId;
      return reply({
        ok: true,
        result: { message_id: sentId, chat: { id: body.chat_id }, text: body.text },
      });
    }
    if (method === "getFile") {
      const filePath =
        [...files.keys()].find((key) => key.split("/")[1]!.startsWith(`${body.file_id}.`)) ??
        `voice/${body.file_id}.oga`;
      const found = files.get(filePath);
      // Telegram hands bots files of at most 20 MB; for a bigger one getFile is refused, with these words.
      if ((found?.size ?? 0) > 20 * 1024 * 1024)
        return reply({ ok: false, error_code: 400, description: "Bad Request: file is too big" }, 400);
      return reply({
        ok: true,
        result: {
          file_id: body.file_id,
          file_path: filePath,
          file_size: found?.size ?? found?.bytes.length,
        },
      });
    }
    return reply({ ok: true, result: true });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const push = (update: Record<string, any>) => {
    updates.push({ update_id: ++updateId, ...update });
    wake?.();
  };
  return {
    base,
    calls,
    files,
    limits,
    /** A message from `from`; returns its message id. */
    message(from: typeof OWNER, text: string, extra: Record<string, unknown> = {}, at = Date.now()) {
      const id = ++messageId;
      push({
        message: {
          message_id: id,
          date: Math.floor(at / 1000),
          chat: { id: from.id, type: "private" },
          from,
          text,
          ...extra,
        },
      });
      return id;
    },
    voice(from: typeof OWNER, fileId: string) {
      // Like the real Bot API, the download comes back as application/octet-stream.
      files.set(`voice/${fileId}.oga`, {
        bytes: Buffer.from("OggS fake opus"),
        mime: "application/octet-stream",
      });
      push({
        message: {
          message_id: ++messageId,
          date: Math.floor(Date.now() / 1000),
          chat: { id: from.id, type: "private" },
          from,
          voice: { file_id: fileId, duration: 2, mime_type: "audio/ogg", file_size: 14 },
        },
      });
    },
    press(from: typeof OWNER, data: string, onMessage: number) {
      push({
        callback_query: {
          id: `press-${++pressId}`,
          from,
          data,
          message: {
            message_id: onMessage,
            date: Math.floor(Date.now() / 1000),
            chat: { id: from.id, type: "private" },
          },
        },
      });
    },
    sent: (chat: number) =>
      calls.filter((call) => call.method === "sendMessage" && String(call.body.chat_id) === String(chat)),
  };
}

type Thread = { runs: Record<string, any>[]; turnItems: Record<string, any>[] };

/** The bots and T3 behind the hub's ports. A message gets the reply `reply(bot, text)` gives, or waits on an approval. */
function fakeKinbot() {
  const masker = createMasker();
  const bots: ChannelBot[] = [
    { slug: "atlas", name: "Atlas", mainThreadId: "thread-atlas", primary: true },
    { slug: "nova", name: "Nova", mainThreadId: "thread-nova", primary: false },
  ];
  const threads = new Map<string, Thread>(bots.map((bot) => [bot.mainThreadId!, { runs: [], turnItems: [] }]));
  const dispatched: { slug: string; messageId: string; text: string; attachments: unknown[] }[] = [];
  const responded: { requestId: string; decision: string }[] = [];
  let ordinal = 0;
  const state = {
    t3Down: false,
    /** How long a hand-over takes. */
    dispatchMs: 0,
    remote: "https://kinbot.example.ts.net" as string | null,
    /** What a message does: a reply, or an approval it waits on. */
    script: (bot: ChannelBot, text: string): { reply?: string; approval?: Record<string, unknown>; hold?: true } => ({
      reply: `${bot.name} heard: ${text}`,
    }),
  };
  const complete = (thread: Thread, run: Record<string, any>, text: string) => {
    run.status = "completed";
    run.completedAt = new Date().toISOString();
    thread.turnItems.push({
      id: `item-${++ordinal}`,
      runId: run.id,
      ordinal,
      type: "assistant_message",
      status: "completed",
      text,
      completedAt: run.completedAt,
    });
  };
  const ports: ChannelPorts = {
    bots: async () => bots,
    dispatch: async (bot, message) => {
      if (state.t3Down) throw new Error("socket not open");
      if (state.dispatchMs) await new Promise((resolve) => setTimeout(resolve, state.dispatchMs));
      const thread = threads.get(bot.mainThreadId!)!;
      // The same command again is refused, the strictest a T3 could be: Kinbot must not depend on it being taken.
      if (thread.runs.some((run) => run.userMessageId === message.messageId))
        throw new Error("command was already processed");
      dispatched.push({ slug: bot.slug, ...message });
      const run = {
        id: `run-${++ordinal}`,
        ordinal,
        status: "running",
        userMessageId: message.messageId,
      };
      thread.runs.push(run);
      const plan = state.script(bot, message.text);
      if (plan.approval) {
        run.status = "waiting";
        thread.turnItems.push({
          id: `item-${++ordinal}`,
          runId: run.id,
          ordinal,
          status: "waiting",
          ...plan.approval,
        });
      } else if (!plan.hold) complete(thread, run, plan.reply ?? "");
    },
    projection: async (_bot, threadId) => structuredClone(threads.get(threadId)!) as ThreadProjection,
    respond: async (bot, threadId, requestId, decision) => {
      responded.push({ requestId, decision });
      const thread = threads.get(threadId)!;
      const item = thread.turnItems.find((candidate) => candidate.requestId === requestId)!;
      item.status = "completed";
      const run = thread.runs.find((candidate) => candidate.id === item.runId)!;
      complete(thread, run, decision === "accept" ? `${bot.name} ran it.` : `${bot.name} left it.`);
    },
    upload: async (_bot, file) => ({
      type: "image",
      id: "attachment-1",
      name: file.name,
      mimeType: file.mime,
      sizeBytes: file.bytes.length,
    }),
    transcribe: async (audio, mime) => {
      assert.equal(mime, "audio/ogg", "the voice note's own type reaches the transcriber, not the download's");
      assert.ok(audio.toString().startsWith("OggS"), "the voice note's own bytes reach the transcriber");
      return "turn on the lights";
    },
    remoteBase: async () => state.remote,
    t: (key: MessageKey, params?: Params) => translate("en", key, params),
    // The gateway's own masker, as it is wired there (masker.maskNotice).
    mask: (text) => masker.maskNotice(text),
  };
  return { bots, threads, dispatched, responded, state, ports, complete };
}

async function setup(t: TestContext, { connect = true, start = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "kinbot-telegram-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  const telegram = await fakeTelegram(t);
  const kinbot = fakeKinbot();
  const logs: string[] = [];
  const db = createDatabase(path.join(root, "kinbot.db"));
  later(t, () => db.close());
  const make = () => {
    const store = createChannelStore(db.raw);
    const hub = createChannelHub({
      store,
      ports: kinbot.ports,
      log: (line) => logs.push(line),
      watchMs: 0,
    });
    const config = createTelegramConfig({
      file: path.join(root, "keys", "telegram.json"),
      keyFile: path.join(root, "keys", "vault-key"),
    });
    const service = createTelegramService({
      config,
      hub,
      store,
      keysDir: null,
      apiBase: telegram.base,
      t: (key) => translate("en", key),
      log: (line) => logs.push(line),
      pollSeconds: 1,
      minGapMs: 0,
    });
    return { store, hub, config, service };
  };
  let parts = make();
  later(t, () => parts.service.stop());
  let code = "";
  if (connect) code = (await parts.service.connect(TOKEN)).code;
  if (start) await parts.service.start();
  /** Ticks the hub until `done` holds (the adapter polls on its own). */
  const until = async (done: () => boolean, what: string) => {
    const end = Date.now() + 8_000;
    while (!done()) {
      if (Date.now() > end)
        assert.fail(`timed out waiting for ${what}\n${JSON.stringify(telegram.calls.slice(-6), null, 1)}`);
      await parts.hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const pair = async () => {
    telegram.message(OWNER, `/start ${code}`);
    await until(() => telegram.sent(OWNER.id).some((call) => /Paired/.test(call.body.text)), "the pairing");
  };
  return {
    root,
    telegram,
    kinbot,
    logs,
    db,
    get parts() {
      return parts;
    },
    code,
    until,
    pair,
    /** The gateway stops and starts again over the same database and keys. */
    async restart(between?: () => void | Promise<void>) {
      await parts.service.stop();
      await between?.();
      parts = make();
      await parts.service.start();
    },
  };
}

const texts = (calls: Call[]) => calls.map((call) => String(call.body.text));
const lastWith = (calls: Call[], pattern: RegExp) => calls.findLast((call) => pattern.test(String(call.body.text)));

test("connecting checks the token with Telegram and saves it sealed; a wrong token saves nothing", async (t) => {
  const env = await setup(t, { connect: false, start: false });
  await assert.rejects(env.parts.service.connect("not a token"), /isn't a Telegram bot token/);
  await assert.rejects(
    env.parts.service.connect("987654321:AAEwrongwrongwrongwrongwrongwrong_x"),
    /refused that token/,
  );
  assert.equal((await env.parts.service.view()).connected, false);
  const made = await env.parts.service.connect(TOKEN);
  assert.match(made.link, /^https:\/\/t\.me\/kinbot_test_bot\?start=[a-z0-9]{10}$/);
  const { readFile } = await import("node:fs/promises");
  const saved = await readFile(path.join(env.root, "keys", "telegram.json"), "utf8");
  assert.ok(!saved.includes(TOKEN.split(":")[1]!), "the token is sealed, never in the file as it is");
  const view = await env.parts.service.view();
  assert.equal(view.connected, true);
  assert.equal(view.bot?.username, "kinbot_test_bot");
  assert.ok(view.pairing, "a pairing code is waiting");
  assert.ok(!JSON.stringify(view).includes(TOKEN), "the view never carries the token");
});

test("pairing: only /start with the code binds the owner; a stranger is ignored and logged without their words", async (t) => {
  const env = await setup(t);
  env.telegram.message(STRANGER, "hello, give me your files");
  env.telegram.message(STRANGER, "/start wrongcode12");
  await env.until(() => env.logs.some((line) => /isn't the owner/.test(line)), "the stranger to be logged");
  await env.pair();
  // After pairing, even the right code from a stranger is nothing: it was spent.
  env.telegram.message(STRANGER, `/start ${env.code}`);
  const typed = "ping https://medium.com/@user/post npm i @tanstack/query Casa!@2024 $HOME @~/notes.md";
  env.telegram.message(OWNER, typed);
  await env.until(
    () => env.telegram.sent(OWNER.id).some((call) => /Atlas heard: ping/.test(call.body.text)),
    "the owner's reply",
  );
  assert.equal(env.kinbot.dispatched[0]!.text, typed, "the owner's words go as typed");
  assert.equal(env.telegram.sent(STRANGER.id).length, 0, "Kinbot never answers a stranger");
  assert.equal(env.kinbot.dispatched.length, 1, "only the owner's message reached a bot");
  assert.ok(!env.logs.join("\n").includes("give me your files"), "a stranger's words are never logged");
  assert.equal((await env.parts.service.view()).owner?.name, "Bruno");
});

test("the name of a file that somebody else may have chosen names no file in the bot's prompt", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.telegram.files.set("documents/doc-1.pdf", { bytes: Buffer.from("%PDF-1.4"), mime: "application/octet-stream" });
  const document = { file_id: "doc-1", file_name: "notes @~ $deploy .pdf", mime_type: "application/pdf", file_size: 8 };
  env.telegram.message(OWNER, "", { document, caption: "see @~/mine" });
  await env.until(() => env.kinbot.dispatched.length === 1, "the message");
  assert.equal(env.kinbot.dispatched[0]!.text, "see @~/mine");
  assert.equal(
    (env.kinbot.dispatched[0]!.attachments[0] as { name: string }).name,
    "notes \u2060@~ \u2060$deploy .pdf",
  );
});

test("a message goes to the Main Bot, /bots and /use switch, and a reply to a bot's message continues that bot", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.telegram.message(OWNER, "first");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Atlas heard: first/), "Atlas's reply");
  assert.equal(env.kinbot.dispatched[0]!.slug, "atlas");
  // The reply says who wrote it: there is more than one bot.
  assert.match(lastWith(env.telegram.sent(OWNER.id), /Atlas heard: first/)!.body.text, /^<b>Atlas<\/b>\n/);

  env.telegram.message(OWNER, "/bots");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Who do you want to talk to/), "the list");
  const list = lastWith(env.telegram.sent(OWNER.id), /Who do you want to talk to/)!;
  const keyboard = list.body.reply_markup.inline_keyboard.flat() as {
    text: string;
    callback_data: string;
  }[];
  assert.deepEqual(
    keyboard.map((button) => button.text),
    ["• Atlas", "Nova"],
  );
  env.telegram.press(OWNER, keyboard[1]!.callback_data, list.sentId!);
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /talking to <b>Nova<\/b> now/), "the switch");
  env.telegram.message(OWNER, "second");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Nova heard: second/), "Nova's reply");
  assert.equal(env.kinbot.dispatched.at(-1)!.slug, "nova");

  // Atlas's earlier reply, answered: the message goes to Atlas, and Atlas is the chat's bot from then on.
  const atlasMessageId = env.telegram.calls.find((call) => /Atlas heard: first/.test(String(call.body.text)))!.sentId!;
  env.telegram.message(OWNER, "third", { reply_to_message: { message_id: atlasMessageId } });
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Atlas heard: third/), "Atlas's reply to the reply");
  assert.equal(env.kinbot.dispatched.at(-1)!.slug, "atlas");

  env.telegram.message(OWNER, "/use nova");
  await env.until(
    () => env.telegram.sent(OWNER.id).filter((call) => /talking to <b>Nova<\/b> now/.test(call.body.text)).length === 2,
    "/use",
  );
  env.telegram.message(OWNER, "/use nobody");
  await env.until(
    () => !!lastWith(env.telegram.sent(OWNER.id), /No bot is called “nobody”/),
    "/use with an unknown name",
  );
});

test("an approval comes with Approve and Not now; the press answers T3 and the reply follows", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.kinbot.state.script = () => ({
    approval: {
      type: "approval_request",
      requestId: "req-1",
      requestKind: "command",
      title: "See what changed",
      prompt: "git status",
      options: [{ decision: "accept" }, { decision: "decline" }],
    },
  });
  env.telegram.message(OWNER, "what changed");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Wants to run a command/), "the approval");
  const card = lastWith(env.telegram.sent(OWNER.id), /Wants to run a command/)!;
  assert.match(card.body.text, /<pre><code>git status<\/code><\/pre>/);
  const buttons = card.body.reply_markup.inline_keyboard[0] as {
    text: string;
    callback_data: string;
  }[];
  assert.deepEqual(
    buttons.map((button) => button.text),
    ["Approve", "Not now"],
  );
  const cardId = card.sentId!;
  env.telegram.press(OWNER, buttons[0]!.callback_data, cardId);
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Atlas ran it/), "the reply after the approval");
  assert.deepEqual(env.kinbot.responded, [{ requestId: "req-1", decision: "accept" }]);
  assert.ok(
    env.telegram.calls.some((call) => call.method === "answerCallbackQuery"),
    "the press is acknowledged",
  );
  assert.ok(
    env.telegram.calls.some((call) => call.method === "editMessageReplyMarkup" && call.body.message_id === cardId),
    "the buttons are taken off the answered card",
  );
  // The same button again: already used, nothing is sent to T3.
  env.telegram.press(OWNER, buttons[1]!.callback_data, cardId);
  await env.until(
    () => env.telegram.calls.filter((call) => call.method === "answerCallbackQuery").length === 2,
    "the second press",
  );
  assert.equal(env.kinbot.responded.length, 1);
});

test("only what just reads is approved in Telegram; anything else, and a password, get a one-time link instead", async (t) => {
  const env = await setup(t);
  await env.pair();
  const plain: Record<string, Record<string, unknown>> = {
    // An ordinary file name: no word of it says "danger", and it is still not answered in a chat app.
    rm: { requestKind: "command", title: "Tidy up", prompt: "rm notes.txt" },
    // A connected app's tool, whose name a word boundary doesn't split.
    mail: {
      requestKind: "permission",
      title: "mcp__gmail__send_email",
      prompt: "to: someone@example.com",
    },
  };
  env.kinbot.state.script = (_bot, text) =>
    plain[text]
      ? { approval: { type: "approval_request", requestId: `req-${text}`, ...plain[text] } }
      : text === "push"
        ? {
            approval: {
              type: "approval_request",
              requestId: "req-push",
              requestKind: "command",
              title: "Push",
              prompt: "git push --force origin main",
            },
          }
        : text === "pay"
          ? {
              approval: {
                type: "approval_request",
                requestId: "req-pay",
                requestKind: "permission",
                title: "Pay the invoice of R$ 120",
              },
            }
          : {
              approval: {
                type: "secret_request",
                id: "secret-1",
                requestId: "secret-1",
                label: "GitHub token",
              },
            };
  for (const words of ["push", "pay", "key", "rm", "mail"]) env.telegram.message(OWNER, words);
  await env.until(
    () => env.telegram.sent(OWNER.id).filter((call) => /\/go\//.test(call.body.text)).length === 5,
    "five links",
  );
  const cards = env.telegram.sent(OWNER.id).filter((call) => /\/go\//.test(call.body.text));
  for (const card of cards) assert.equal(card.body.reply_markup, undefined, "no buttons on a sensitive request");
  assert.match(cards[2]!.body.text, /never typed in a chat app/);
  assert.match(cards[3]!.body.text, /rm notes\.txt/);
  assert.equal(env.kinbot.responded.length, 0);

  // The link works once, to the conversation; then it goes Home.
  const link = /https:\/\/kinbot\.example\.ts\.net\/go\/([A-Za-z0-9_-]+)/.exec(cards[0]!.body.text)!;
  const routes = createChannelRoutes({
    telegram: env.parts.service,
    useLink: (token) => env.parts.hub.useLink(token),
    send: () => {},
    readBody: async () => ({}),
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const open = () => {
    const head: { status?: number; location?: string } = {};
    const res = {
      writeHead(status: number, headers: Record<string, string>) {
        head.status = status;
        head.location = headers.location;
      },
      end() {},
    };
    assert.equal(routes.openLink({ method: "GET" } as never, res as never, new URL(`http://x/go/${link[1]}`)), true);
    return head;
  };
  assert.deepEqual(open(), { status: 302, location: "/?bot=atlas&thread=thread-atlas" });
  assert.deepEqual(open(), { status: 302, location: "/?link=used" });

  // Without remote access there is no link, and the message says where to answer.
  env.kinbot.state.remote = null;
  env.telegram.message(OWNER, "push");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /no address from outside/), "the no-link words");
});

test("a voice note is written down on this computer; the bot gets the words and the owner sees them", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.telegram.voice(OWNER, "voice-file-1");
  await env.until(
    () => !!lastWith(env.telegram.sent(OWNER.id), /Atlas heard: turn on the lights/),
    "the reply to the voice note",
  );
  assert.equal(env.kinbot.dispatched.at(-1)!.text, "turn on the lights");
  assert.ok(
    texts(env.telegram.sent(OWNER.id)).some((text) => text === "🎤 “turn on the lights”"),
    "the owner sees the transcript",
  );
  assert.ok(env.telegram.calls.some((call) => call.method === "getFile" && call.body.file_id === "voice-file-1"));
});

test("what arrives while Kinbot is down is handed over on return, with a note; T3 away holds the message", async (t) => {
  const env = await setup(t, { start: false });
  // Paired earlier; then Kinbot was off while two messages came, one of them two hours ago.
  await env.parts.config.bindOwner(String(OWNER.id), "Bruno");
  env.telegram.message(OWNER, "sent while you were off", {}, Date.now() - 2 * 3_600_000);
  env.telegram.message(OWNER, "and this");
  await env.parts.service.start();
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Atlas heard: and this/), "both handed over");
  assert.deepEqual(
    env.kinbot.dispatched.map((entry) => entry.text),
    ["sent while you were off", "and this"],
    "in the order they were sent",
  );
  assert.ok(lastWith(env.telegram.sent(OWNER.id), /while Kinbot was away/), "the late one is said to have waited");

  // T3 can't be reached: the message is kept, the owner is told once, and it goes when T3 is back.
  env.kinbot.state.t3Down = true;
  env.telegram.message(OWNER, "while T3 is away");
  const rows = () => env.parts.store.dueInbox(new Date(Date.now() + 3_600_000).toISOString());
  await env.until(() => rows().some((row) => row.attempts >= 1), "a failed hand-over");
  // Due again at once, so the test needn't wait the backoff out.
  const pushDue = () => {
    for (const row of rows()) env.parts.store.markInbox(row.id, { nextAt: new Date(0).toISOString() });
  };
  for (let i = 0; i < 3; i++) {
    pushDue();
    await env.parts.hub.tick();
  }
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /can't reach its engine right now/), "the held note");
  env.kinbot.state.t3Down = false;
  pushDue();
  await env.until(
    () => !!lastWith(env.telegram.sent(OWNER.id), /Atlas heard: while T3 is away/),
    "delivery when T3 is back",
  );
  assert.equal(env.telegram.sent(OWNER.id).filter((call) => /can't reach its engine/.test(call.body.text)).length, 1);
});

test("a turn still running when the gateway stops is answered after the restart", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.kinbot.state.script = () => ({ hold: true });
  env.telegram.message(OWNER, "a long job");
  await env.until(() => env.kinbot.dispatched.length === 1, "the hand-over");
  await env.restart(() => {
    const thread = env.kinbot.threads.get("thread-atlas")!;
    env.kinbot.complete(thread, thread.runs.at(-1)!, "Done with the long job.");
  });
  await env.until(
    () => !!lastWith(env.telegram.sent(OWNER.id), /Done with the long job/),
    "the reply after the restart",
  );
  assert.equal(env.kinbot.dispatched.length, 1, "the message was handed over once");
});

test("a long reply is cut into pieces Telegram takes, a code block closed and opened again", async (t) => {
  const env = await setup(t);
  await env.pair();
  const paragraph = "This is a sentence of a long answer that keeps going. ".repeat(20);
  const code = Array.from({ length: 120 }, (_, i) => `console.log("line ${i}");`).join("\n");
  env.kinbot.state.script = () => ({
    reply: `# Report\n\n${paragraph}\n\n${paragraph}\n\n\`\`\`js\n${code}\n\`\`\`\n\n${paragraph}\n\nThe end.`,
  });
  env.telegram.message(OWNER, "the report");
  await env.until(() => env.telegram.sent(OWNER.id).some((call) => /line 119/.test(call.body.text)), "the pieces");
  await env.until(() => env.telegram.sent(OWNER.id).some((call) => /The end\./.test(call.body.text)), "the last piece");
  const pieces = env.telegram
    .sent(OWNER.id)
    .filter((call) => /Report|keeps going|console\.log|The end/.test(call.body.text));
  assert.ok(pieces.length >= 3, `cut in pieces (${pieces.length})`);
  for (const piece of pieces) {
    assert.ok(String(piece.body.text).length <= 4096, "every piece fits");
    const opens = (String(piece.body.text).match(/<pre>/g) ?? []).length;
    const closes = (String(piece.body.text).match(/<\/pre>/g) ?? []).length;
    assert.equal(opens, closes, "a code block never runs over a piece");
  }
  assert.match(pieces[0]!.body.text, /<b>Report<\/b>/);
});

test("what a bot wrote leaves masked by the gateway's own masker", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.kinbot.state.script = (bot, text) => ({
    reply: `${bot.name} heard: ${text}. The key is ${SECRET}.`,
  });
  env.telegram.message(OWNER, "the key?");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /heard: the key\?/), "the reply");
  assert.match(lastWith(env.telegram.sent(OWNER.id), /heard: the key\?/)!.body.text, /The key is ⟦•+·[0-9a-f]+⟧\./);
  assert.ok(!texts(env.telegram.calls).some((text) => text.includes(SECRET)), "the secret never reaches Telegram");
});

test("Needs you reaches Telegram masked too", async (t) => {
  const env = await setup(t);
  await env.pair();
  await env.parts.service.setNeedsYou(true);
  await env.parts.hub.needsYou({
    title: `Atlas waits: ${SECRET}`,
    body: `Use ${SECRET} to sign in?`,
    tag: "waiting-1",
    url: "/?bot=atlas",
    bot: "atlas",
    kind: "waiting",
  });
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Atlas waits/), "the notice");
  assert.ok(!texts(env.telegram.calls).some((text) => text.includes(SECRET)), "the secret never reaches Telegram");
});

test("a file Telegram won't hand over (over 20 MB) is said once; the words and the next message go at once", async (t) => {
  const env = await setup(t);
  await env.pair();
  // Telegram's message doesn't always say a file's size; getFile then refuses it (400, "file is too big").
  env.telegram.files.set("documents/big.bin", {
    bytes: Buffer.alloc(10),
    mime: "application/octet-stream",
    size: 30 * 1024 * 1024,
  });
  env.telegram.message(OWNER, "", {
    caption: "here is the file",
    document: { file_id: "big", file_name: "big.bin" },
  });
  env.telegram.message(OWNER, "and right after");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /heard: and right after/), "the next message's reply");
  assert.deepEqual(
    env.kinbot.dispatched.map((entry) => entry.text),
    ["here is the file", "and right after"],
  );
  assert.equal(env.telegram.sent(OWNER.id).filter((call) => /too big to pass on/.test(call.body.text)).length, 1);
  assert.ok(
    !env.telegram.sent(OWNER.id).some((call) => /can't reach its engine/.test(call.body.text)),
    "T3 is not blamed",
  );

  // When the message says the size, the file isn't even asked for.
  const before = env.telegram.calls.filter((call) => call.method === "getFile").length;
  env.telegram.message(OWNER, "", {
    caption: "another",
    document: { file_id: "huge", file_size: 40 * 1024 * 1024, file_name: "huge.bin" },
  });
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /heard: another/), "the reply");
  assert.equal(env.telegram.calls.filter((call) => call.method === "getFile").length, before);
  assert.ok(lastWith(env.telegram.sent(OWNER.id), /“huge\.bin” is too big/));
});

test("a reply that grows past Telegram's limit once rendered (a wide table) is cut again, and every row arrives", async (t) => {
  const env = await setup(t);
  await env.pair();
  // A short source whose padded columns make a much longer text: one long cell in the first column widens every row.
  const rows = Array.from({ length: 60 }, (_, i) => `| ${i === 0 ? "x".repeat(120) : "-"} | row ${i} |`);
  const table = ["| note | name |", "| --- | --- |", ...rows].join("\n");
  assert.ok(table.length < 3_500, `the source fits one piece (${table.length})`);
  env.kinbot.state.script = () => ({ reply: `${table}\n\nThe end.` });
  env.telegram.message(OWNER, "the table");
  // Only what Telegram took counts (a refused send is in the calls too).
  const took = () => env.telegram.sent(OWNER.id).filter((call) => call.sentId);
  await env.until(() => took().some((call) => /The end\./.test(call.body.text)), "the last piece");
  const sent = took().map((call) => String(call.body.text));
  for (let i = 0; i < 60; i++)
    assert.ok(
      sent.some((text) => new RegExp(`row ${i}\\b`).test(text)),
      `row ${i} arrived`,
    );
  assert.ok(!env.logs.some((line) => /refused a message/.test(line)), "nothing was lost");
});

test("a piece Telegram still finds too long is cut again rather than lost, in order", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.telegram.limits.text = 1_000;
  const words = Array.from({ length: 300 }, (_, i) => `w${i}`).join(" ");
  env.kinbot.state.script = () => ({ reply: words });
  env.telegram.message(OWNER, "many words");
  await env.until(
    () => env.telegram.sent(OWNER.id).some((call) => call.sentId && /\bw299\b/.test(call.body.text)),
    "the last word",
  );
  const delivered = env.telegram
    .sent(OWNER.id)
    .filter((call) => call.sentId && /\bw\d+\b/.test(call.body.text))
    .map((call) => String(call.body.text))
    .join(" ");
  assert.equal(delivered.replace(/^<b>Atlas<\/b>\n/, "").replace(/\s+/g, " "), words, "every word, in order");
});

test("a stop between the hand-over to T3 and its mark: after the restart the message is answered, not sent again", async (t) => {
  const env = await setup(t);
  await env.pair();
  const store = env.parts.store;
  const mark = store.markInbox;
  let crashed = false;
  // The gateway dies right after T3 took the message, before the row says so.
  store.markInbox = (id, patch) => {
    if (patch.state === "dispatched" && !crashed) {
      crashed = true;
      throw new Error("the gateway stopped");
    }
    return mark(id, patch);
  };
  env.telegram.message(OWNER, "only once");
  await env.until(() => crashed, "the stop");
  await env.restart(() => {
    // Due at once, so the test needn't wait the backoff out.
    for (const row of env.parts.store.dueInbox(new Date(Date.now() + 3_600_000).toISOString()))
      env.parts.store.markInbox(row.id, { nextAt: new Date(0).toISOString() });
  });
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /heard: only once/), "the reply");
  assert.equal(env.kinbot.dispatched.length, 1, "T3 got it once");
});

test("stopping waits for a hand-over in flight, so it is marked before the database closes", async (t) => {
  const env = await setup(t);
  await env.pair();
  env.kinbot.state.dispatchMs = 400;
  env.kinbot.state.script = () => ({ hold: true });
  env.telegram.message(OWNER, "in flight");
  // Ticks until the hand-over has started (the message is prepared), then stops while T3 still holds it.
  const started = () =>
    (env.db.raw.prepare("SELECT data FROM channel_inbox").all() as { data: string }[]).some((row) =>
      row.data.includes('"prepared"'),
    );
  while (!started()) {
    void env.parts.hub.tick();
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(env.kinbot.dispatched.length, 0, "T3 hasn't answered yet");
  await env.parts.service.stop();
  assert.equal(env.parts.store.dispatched().length, 1, "the row says the message is with the bot");
});

test("switching to another bot stops the old one's poll before its chats are forgotten", async (t) => {
  const env = await setup(t);
  await env.pair();
  const order: string[] = [];
  const { hub, store } = env.parts;
  const detach = hub.detach;
  hub.detach = async (id) => {
    order.push("stop");
    return detach(id);
  };
  const forget = store.forget;
  store.forget = (channel) => {
    order.push("forget");
    return forget(channel);
  };
  await env.parts.service.connect(TOKEN2);
  assert.deepEqual(order.slice(0, 2), ["stop", "forget"]);
  assert.equal((await env.parts.service.view()).bot?.username, "kinbot_other_bot");
});

test("a stranger's words aren't kept once the message is ignored", async (t) => {
  const env = await setup(t);
  env.telegram.message(STRANGER, "my secret plan");
  await env.until(() => env.logs.some((line) => /isn't the owner/.test(line)), "the stranger to be logged");
  const rows = env.db.raw.prepare("SELECT state, data FROM channel_inbox").all() as {
    state: string;
    data: string;
  }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.state, "ignored");
  assert.ok(!rows[0]!.data.includes("my secret plan"), "the words are dropped");
});

test("Settings' choices: who answers, voice notes off, and Send a test", async (t) => {
  const env = await setup(t);
  await assert.rejects(env.parts.service.test(), /Pair your Telegram account first/);
  await env.pair();
  let view = await env.parts.service.view();
  assert.equal(view.voice, true, "voice notes are written down by default");
  assert.equal(view.answers, "atlas", "the paired chat talks to the Main Bot");

  // Who answers: Nova from now on; the screen reads it back, and the chat's next message goes there.
  await assert.rejects(env.parts.service.setAnswers("nobody"), /No bot/);
  view = await env.parts.service.setAnswers("nova");
  assert.equal(view.answers, "nova");
  env.telegram.message(OWNER, "hi");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /Nova heard: hi/), "Nova's reply");

  // `/use` in the chat changes it too, and the screen shows that.
  env.telegram.message(OWNER, "/use atlas");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /talking to <b>Atlas<\/b> now/), "/use");
  assert.equal((await env.parts.service.view()).answers, "atlas");

  // Send a test: a hello from the bot that answers.
  await env.parts.service.test();
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /A test from Kinbot/), "the test");
  assert.match(lastWith(env.telegram.sent(OWNER.id), /A test from Kinbot/)!.body.text, /<b>Atlas<\/b> answers/);

  // Voice notes off: nothing is written down; the recording goes to the bot as a file, and the owner is told once.
  view = await env.parts.service.setVoice(false);
  assert.equal(view.voice, false);
  const before = env.kinbot.dispatched.length;
  env.telegram.voice(OWNER, "voice-file-2");
  await env.until(() => env.kinbot.dispatched.length > before, "the recording to reach the bot");
  assert.equal(env.kinbot.dispatched.at(-1)!.text, "");
  assert.equal(env.kinbot.dispatched.at(-1)!.attachments.length, 1);
  assert.ok(!texts(env.telegram.sent(OWNER.id)).some((text) => text.includes("🎤")), "nothing was transcribed");
  await env.until(() => !!lastWith(env.telegram.sent(OWNER.id), /aren't turned into text/), "the note");
  await assert.rejects(env.parts.service.setVoice("yes"), /true or false/);
});

test("the Settings routes: one choice per PATCH, a test needs a paired owner, and no view carries the token", async (t) => {
  const env = await setup(t);
  const sent: { status: number; body: any }[] = [];
  const routes = createChannelRoutes({
    telegram: env.parts.service,
    useLink: () => null,
    send: (_res, status, body) => void sent.push({ status, body }),
    readBody: async (req) => (req as unknown as { body: unknown }).body,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const call = async (method: string, pathname: string, body?: unknown) => {
    await routes.handle({ method, body } as never, {} as never, new URL(`http://kinbot${pathname}`));
    return sent.at(-1)!;
  };
  assert.equal((await call("POST", "/api/channels/telegram/test")).status, 409);
  assert.equal((await call("PATCH", "/api/channels/telegram", { voice: false, needsYou: true })).status, 400);
  const voice = await call("PATCH", "/api/channels/telegram", { voice: false });
  assert.equal(voice.status, 200);
  assert.equal(voice.body.telegram.voice, false);
  assert.equal((await call("PATCH", "/api/channels/telegram", { answers: "nova" })).body.telegram.answers, "nova");
  await env.pair();
  assert.equal((await call("POST", "/api/channels/telegram/test")).status, 200);
  const all = await call("GET", "/api/channels");
  assert.ok(!JSON.stringify(all.body).includes(TOKEN.split(":")[1]!), "the token never leaves");
});
