// (#74) The WhatsApp channel end to end against a fake of the library layer (no WhatsApp, no network: the real library is
// never imported here) and a fake T3 behind the hub's ports: linking by QR after the risk, owner-only, groups and other
// people ignored, the self chat, approvals through the link, voice notes, files over the limit, reconnecting, a session
// WhatsApp ended, the day's cap, and nothing lost across a restart.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { translate, type MessageKey, type Params } from "../shared/i18n/index.mts";
import { createChannelRoutes } from "./channel-routes.mts";
import { createChannelStore } from "./channel-store.mts";
import { whatsappText } from "./channel-text.mts";
import {
  createWhatsAppAdapter,
  selfMessage,
  type WaConnection,
  type WaMediaRef,
  type WaRawMessage,
  type WhatsAppLibrary,
} from "./channel-whatsapp.mts";
import { createWhatsAppConfig } from "./channel-whatsapp-config.mts";
import { createWhatsAppService } from "./channel-whatsapp-service.mts";
import {
  ChannelMediaError,
  createChannelHub,
  stopEach,
  type ChannelBot,
  type ChannelPorts,
  type ThreadProjection,
} from "./channels.mts";
import { createDatabase } from "./db.mts";
import { createKeyRotation } from "./rotate-keys.mts";
import { later } from "./test-cleanup.mts";
import { decrypt } from "./vault.mts";

const ME = { id: "5511987654321:7@s.whatsapp.net", lid: "123456789012345:7@lid", name: "Bruno" };
const SELF = "5511987654321@s.whatsapp.net";
const SELF_LID = "123456789012345@lid";
const FRIEND = "5511900000001@s.whatsapp.net";
const FRIEND_LID = "987654321098765@lid";
const GROUP = "120363000000000001@g.us";
/** What the fake library saves as the session: it must never show up in a file in the clear, or in a view. */
const SESSION = "SESSION-KEYS-noise-Signal-identity-xyz";
const en = (key: MessageKey, params?: Params) => translate("en", key, params);

/** One socket the fake library opened: its listeners, what it sent, and whether it was ended or logged out. */
type FakeSocket = {
  session: string | null;
  saveSession: (session: () => string, options?: { now?: boolean }) => void;
  resend: (id: string) => string | null;
  connection: ((update: WaConnection) => void)[];
  messages: ((batch: { type: string; messages: WaRawMessage[] }) => void)[];
  ended: boolean;
  loggedOut: boolean;
  /** Runs while the socket closes: what the library had read (and acknowledged) and hands over only now. */
  whileClosing: (() => void) | null;
};

function fakeLibrary() {
  const sockets: FakeSocket[] = [];
  const sent: { jid: string; text: string; id: string }[] = [];
  const files = new Map<string, Buffer>();
  const downloads: string[] = [];
  let ordinal = 0;
  const library: WhatsAppLibrary = {
    open({ session, saveSession, resend }) {
      const socket: FakeSocket = {
        session,
        saveSession,
        resend,
        connection: [],
        messages: [],
        ended: false,
        loggedOut: false,
        whileClosing: null,
      };
      sockets.push(socket);
      return {
        onConnection: (listener) => void socket.connection.push(listener),
        onMessages: (listener) => void socket.messages.push(listener),
        // As Baileys' generateMessageIDV2: what every WhatsApp Web sends, nothing of Kinbot's own.
        newId: () =>
          "3EB0" +
          createHash("sha256").update(`${++ordinal}-${Math.random()}`).digest("hex").toUpperCase().slice(0, 18),
        async sendText(jid, text, id) {
          if (socket.ended) throw new Error("socket closed");
          sent.push({ jid, text, id });
        },
        async logout() {
          socket.loggedOut = true;
          for (const listener of socket.connection) listener({ connection: "close", code: 401, me: ME });
        },
        async close() {
          await new Promise((resolve) => setTimeout(resolve, 5));
          socket.whileClosing?.();
          socket.ended = true;
        },
      };
    },
    async download(media: WaMediaRef, maxBytes: number) {
      downloads.push(media.directPath ?? "");
      const bytes = files.get(media.directPath ?? "");
      if (!bytes) throw new ChannelMediaError("gone");
      if (bytes.length > maxBytes) throw new ChannelMediaError("too big", { tooBig: true });
      return bytes;
    },
  };
  const current = () => sockets.at(-1)!;
  const emit = (update: WaConnection) => {
    for (const listener of current().connection) listener(update);
  };
  const deliver = (messages: WaRawMessage[], type = "notify") => {
    for (const listener of current().messages) listener({ type, messages });
  };
  /**
   * A message as Baileys 7.2.0 decodes it (Utils/decode-wa-message.js): `remoteJid` is the chat, and in a 1:1 chat
   * `remoteJidAlt` is the *sender's* other id (the owner's, on whatever the owner writes, to anyone); a group, status or
   * broadcast list has none. `peer`: a message between the owner's own devices (no recipient: the chat is the owner).
   * `toSelf` as the bridge marks it: the stanza went from the owner to the owner's own number.
   */
  const raw = (
    remoteJid: string,
    message: Record<string, any>,
    {
      fromMe = true,
      id = `3A${String(++ordinal).padStart(10, "0")}`,
      at = Date.now(),
      peer = false,
      toSelf = fromMe && !peer && (remoteJid === SELF || remoteJid === SELF_LID),
    }: { fromMe?: boolean; id?: string; at?: number; peer?: boolean; toSelf?: boolean } = {},
  ): WaRawMessage => {
    const broadcast = remoteJid.endsWith("@broadcast");
    const shared = remoteJid.endsWith("@g.us") || broadcast;
    const byLid = remoteJid.endsWith("@lid");
    const remoteJidAlt = shared ? undefined : fromMe ? (byLid ? SELF : SELF_LID) : byLid ? FRIEND : FRIEND_LID;
    return {
      key: { id, remoteJid, remoteJidAlt, fromMe },
      ...(peer ? { category: "peer" } : {}),
      broadcast,
      ...(remoteJid === "status@broadcast" ? { statusKind: "personal" } : {}),
      messageTimestamp: Math.floor(at / 1000),
      pushName: "Bruno",
      message,
      toSelf,
    };
  };
  return {
    library,
    sockets,
    sent,
    files,
    downloads,
    current,
    emit,
    raw,
    deliver,
    qr: (code = "2@qr-code,abc,def,ghi") => emit({ qr: code, me: null }),
    /** The phone scans the QR: the session is saved, WhatsApp asks for a new connection, and it opens linked. */
    scan() {
      current().saveSession(() => SESSION, { now: true });
      emit({ connection: "close", code: 515, me: ME });
      emit({ connection: "open", me: ME });
    },
    /** The owner writes in their own chat ("Message yourself"); returns the message's id. */
    self(text: string, options: { id?: string; at?: number; jid?: string; type?: string } = {}) {
      const made = raw(options.jid ?? SELF, { conversation: text }, options);
      deliver([made], options.type);
      return made.key!.id!;
    },
    /** What went to the owner's own chat. */
    texts: () => sent.filter((one) => one.jid === SELF).map((one) => one.text),
  };
}

type Thread = { runs: Record<string, any>[]; turnItems: Record<string, any>[] };

/** The bots and T3 behind the hub's ports: a message gets "<bot> heard: <text>", or waits on the approval it is given. */
function fakeKinbot() {
  const bots: ChannelBot[] = [
    { slug: "atlas", name: "Atlas", mainThreadId: "thread-atlas", primary: true },
    { slug: "nova", name: "Nova", mainThreadId: "thread-nova", primary: false },
  ];
  const threads = new Map<string, Thread>(bots.map((bot) => [bot.mainThreadId!, { runs: [], turnItems: [] }]));
  const dispatched: { slug: string; messageId: string; text: string; attachments: unknown[] }[] = [];
  const responded: { requestId: string; decision: string }[] = [];
  const heard: string[] = [];
  let ordinal = 0;
  const state = {
    approval: null as Record<string, unknown> | null,
  };
  const ports: ChannelPorts = {
    bots: async () => bots,
    dispatch: async (bot, message) => {
      const thread = threads.get(bot.mainThreadId!)!;
      if (thread.runs.some((run) => run.userMessageId === message.messageId))
        throw new Error("command was already processed");
      dispatched.push({ slug: bot.slug, ...message });
      const run = { id: `run-${++ordinal}`, ordinal, status: "running", userMessageId: message.messageId };
      thread.runs.push(run);
      if (state.approval) {
        run.status = "waiting";
        thread.turnItems.push({
          id: `item-${++ordinal}`,
          runId: run.id,
          ordinal,
          status: "waiting",
          ...state.approval,
        });
        return;
      }
      run.status = "completed";
      thread.turnItems.push({
        id: `item-${++ordinal}`,
        runId: run.id,
        ordinal,
        type: "assistant_message",
        status: "completed",
        text: `${bot.name} heard: ${message.text}`,
        completedAt: new Date().toISOString(),
      });
    },
    projection: async (_bot, threadId) => structuredClone(threads.get(threadId)!) as ThreadProjection,
    respond: async (_bot, _threadId, requestId, decision) => void responded.push({ requestId, decision }),
    upload: async (_bot, file) => ({ type: "file", id: "attachment-1", name: file.name, mimeType: file.mime }),
    transcribe: async (audio, mime) => {
      heard.push(`${mime}|${audio.toString()}`);
      return "turn on the lights";
    },
    remoteBase: async () => "https://kinbot.example.ts.net",
    t: en,
    mask: (text) => text,
  };
  return { bots, dispatched, responded, heard, state, ports };
}

async function setup(t: TestContext, { link = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "kinbot-whatsapp-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  const wa = fakeLibrary();
  const kinbot = fakeKinbot();
  const logs: string[] = [];
  const db = createDatabase(path.join(root, "kinbot.db"));
  const file = path.join(root, "keys", "whatsapp.json");
  let loads = 0;
  const make = () => {
    const store = createChannelStore(db.raw);
    const hub = createChannelHub({ store, ports: kinbot.ports, log: (line) => logs.push(line), watchMs: 0 });
    const config = createWhatsAppConfig({ file, keyFile: path.join(root, "keys", "vault-key"), writeEveryMs: 5 });
    const service = createWhatsAppService({
      config,
      hub,
      store,
      loadLibrary: async () => (loads++, wa.library),
      t: en,
      log: (line) => logs.push(line),
      minGapMs: 0,
      jitterMs: 0,
      retryMs: 20,
    });
    return { store, hub, config, service };
  };
  let parts = make();
  later(t, async () => {
    await parts.service.stop();
    await parts.hub.stop();
    db.close();
  });
  await parts.service.start();
  const until = async (done: () => boolean, what: string) => {
    const end = Date.now() + 8_000;
    while (!done()) {
      if (Date.now() > end) assert.fail(`timed out waiting for ${what}\n${JSON.stringify(wa.sent.slice(-4), null, 1)}`);
      await parts.hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  if (link) {
    await parts.service.connect(true);
    wa.qr();
    wa.scan();
    await until(() => !!parts.config.owner(), "the owner");
  }
  return {
    root,
    file,
    wa,
    kinbot,
    logs,
    db,
    loads: () => loads,
    get parts() {
      return parts;
    },
    until,
    inbox: () =>
      db.raw.prepare(`SELECT external_id, state, data FROM channel_inbox WHERE channel = 'whatsapp'`).all() as {
        external_id: string;
        state: string;
        data: string;
      }[],
    async restart(between?: () => void | Promise<void>) {
      await parts.service.stop();
      await parts.hub.stop();
      await between?.();
      parts = make();
      await parts.service.start();
    },
  };
}

test("connecting needs the risk read; the QR shows, the number that scans it is the owner, the session stays sealed", async (t) => {
  const env = await setup(t, { link: false });
  assert.equal(env.loads(), 0, "nothing loads the library before the owner connects");
  await assert.rejects(env.parts.service.connect(undefined), (error: any) => error.status === 400);
  assert.equal(env.wa.sockets.length, 0, "no connection without the risk read");

  let view = await env.parts.service.connect(true);
  assert.equal(view.stage, "linking");
  env.wa.qr("2@first-qr");
  view = await env.parts.service.view();
  assert.equal(view.qr, "2@first-qr", "the page gets the QR to draw");
  env.wa.qr("2@second-qr");
  assert.equal((await env.parts.service.view()).qr, "2@second-qr", "a fresh QR replaces the old one");

  env.wa.scan();
  await env.until(() => !!env.parts.config.owner(), "the owner");
  view = await env.parts.service.view();
  assert.equal(view.stage, "on");
  assert.equal(view.qr, null, "no QR once linked");
  assert.equal(view.owner?.number, "+5511987654321");
  assert.equal(env.parts.config.owner()?.id, SELF, "the owner is the person, not one of their devices");
  assert.equal(env.wa.sockets.length, 2, "WhatsApp's restart after the scan opens the same session again");

  await env.parts.config.flush();
  const onDisk = await readFile(env.file, "utf8");
  assert.ok(!onDisk.includes(SESSION), "the session is sealed with the vault key");
  assert.match(onDisk, /"sealed": \{/u);
  assert.ok(!JSON.stringify(view).includes(SESSION), "no view carries the session");
});

test("only the owner's own chat is read: other people, groups, status and the owner's chats with others are dropped", async (t) => {
  const env = await setup(t);
  env.wa.deliver([
    env.wa.raw(FRIEND, { conversation: "hi from a friend" }, { fromMe: false }),
    env.wa.raw(FRIEND, { conversation: "the owner writing to a friend" }),
    env.wa.raw(GROUP, { conversation: "group chatter" }, { fromMe: false }),
    env.wa.raw(GROUP, { conversation: "the owner in a group" }),
    env.wa.raw("status@broadcast", { conversation: "a status" }, { fromMe: false }),
    env.wa.raw("120363000000000002@newsletter", { conversation: "a channel post" }, { fromMe: false }),
    env.wa.raw(SELF, { reactionMessage: { text: "👍" } }),
  ]);
  env.wa.self("what's on today?");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: what's on today?")), "the reply");
  assert.deepEqual(
    env.kinbot.dispatched.map((one) => one.text),
    ["what's on today?"],
  );
  const kept = env.inbox();
  assert.equal(kept.length, 1, "nothing of other chats is kept, not even who wrote");
  assert.ok(!kept.some((row) => /friend|group|status|channel post/u.test(row.data)));
  assert.ok(
    env.wa.sent.every((one) => one.jid === SELF),
    "every reply goes to the owner's own chat",
  );
});

test("the self chat by its LID is the same chat; Kinbot's own messages never come back as requests", async (t) => {
  const env = await setup(t);
  env.wa.self("by lid", { jid: SELF_LID });
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: by lid")), "the reply");
  const before = env.kinbot.dispatched.length;
  // What Kinbot sent, echoed back by WhatsApp to this device (as the phone sees it too).
  const echoed = env.wa.sent.at(-1)!;
  assert.match(echoed.id, /^3EB0[0-9A-F]{18}$/u, "a WhatsApp Web id like any other");
  assert.ok(!echoed.id.startsWith("3EB04B42"), "no prefix of Kinbot's own marks it as automated");
  env.wa.self(echoed.text, { id: echoed.id });
  env.wa.self("an old one", { at: Date.now() - 86_400_000 });
  env.wa.self("again", { id: `3EB0${"F".repeat(18)}` });
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: again")), "the next reply");
  assert.equal(env.kinbot.dispatched.length, before + 1, "the echo and history from before the link are skipped");
  assert.equal(env.wa.current().resend(echoed.id), echoed.text, "the phone can ask for Kinbot's message again");
});

test("an approval never has buttons on WhatsApp: it goes to the one-time link, and a number never answers it", async (t) => {
  const env = await setup(t);
  env.kinbot.state.approval = {
    type: "approval_request",
    requestId: "req-1",
    requestKind: "file-read",
    title: "Read notes.txt",
    prompt: "cat notes.txt",
  };
  env.wa.self("read my notes");
  await env.until(() => env.wa.texts().some((text) => text.includes("/go/")), "the link");
  const card = env.wa.texts().find((text) => text.includes("/go/"))!;
  assert.match(card, /https:\/\/kinbot\.example\.ts\.net\/go\/[A-Za-z0-9_-]+/u);
  assert.doesNotMatch(card, /<b>|<a /u, "WhatsApp's marks, not HTML");
  env.kinbot.state.approval = null;
  env.wa.self("1");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: 1")), "the number as a message");
  assert.deepEqual(env.kinbot.responded, [], "the approval was not answered");

  env.wa.self("/bots");
  await env.until(() => env.wa.texts().some((text) => /_2_ · Nova/u.test(text)), "the numbered list");
  env.wa.self("2");
  await env.until(() => env.wa.texts().some((text) => /\*Nova\* now/u.test(text)), "the switch");
  env.wa.self("hello");
  await env.until(() => env.wa.texts().some((text) => text.includes("Nova heard: hello")), "Nova's reply");
});

test("a voice note is written down here from its own Ogg type; a file over the limit is said once and never fetched", async (t) => {
  const env = await setup(t);
  env.wa.files.set("/v/voice-1", Buffer.from("OggS fake opus"));
  env.wa.deliver([
    env.wa.raw(SELF, {
      audioMessage: {
        ptt: true,
        mimetype: "audio/ogg; codecs=opus",
        fileLength: 14,
        directPath: "/v/voice-1",
        mediaKey: new Uint8Array([1, 2, 3]),
      },
    }),
  ]);
  await env.until(() => env.kinbot.dispatched.some((one) => one.text === "turn on the lights"), "the words");
  assert.deepEqual(env.kinbot.heard, ["audio/ogg; codecs=opus|OggS fake opus"]);
  await env.until(() => env.wa.texts().some((text) => text.includes("🎤")), "the transcript shown");

  env.wa.files.set("/d/big", Buffer.alloc(16));
  env.wa.deliver([
    env.wa.raw(SELF, {
      documentWithCaptionMessage: {
        message: {
          documentMessage: {
            fileName: "huge.zip",
            caption: "here is the backup",
            mimetype: "application/zip",
            fileLength: { toNumber: () => 30 * 1024 * 1024 },
            directPath: "/d/big",
            mediaKey: "AQID",
          },
        },
      },
    }),
  ]);
  env.wa.self("and after it");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: and after it")), "the next message");
  assert.ok(
    env.kinbot.dispatched.some((one) => one.text === "here is the backup"),
    "the caption goes on its own",
  );
  assert.equal(env.wa.texts().filter((text) => text.includes("huge.zip")).length, 1, "said once");
  assert.deepEqual(env.wa.downloads, ["/v/voice-1"], "the big file was refused before any download");
});

test("a dropped connection comes back on its own; a link WhatsApp ended stops, wipes the session and offers a new QR", async (t) => {
  const env = await setup(t);
  env.wa.emit({ connection: "close", code: 428, me: ME });
  assert.equal((await env.parts.service.view()).stage, "reconnecting");
  await env.until(() => env.wa.sockets.length === 3, "a new connection");
  assert.equal(env.wa.current().session, SESSION, "with the same session");
  env.wa.emit({ connection: "open", me: ME });
  assert.equal((await env.parts.service.view()).stage, "on");
  env.wa.self("still here?");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: still here?")), "the reply");

  // Removed in Linked devices on the phone.
  env.wa.emit({ connection: "close", code: 401, me: ME });
  await env.until(() => !!env.parts.config.dropped(), "the drop");
  const view = await env.parts.service.view();
  assert.equal(view.stage, "dropped");
  assert.equal(view.dropped?.reason, "logged-out");
  assert.equal(view.session, false, "the dead session is gone");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(env.wa.sockets.length, 3, "nothing tries again in a loop");

  await env.restart();
  assert.equal((await env.parts.service.view()).stage, "dropped", "a restart keeps saying so, without connecting");
  assert.equal(env.wa.sockets.length, 3);

  const again = await env.parts.service.connect(true);
  assert.equal(again.stage, "linking");
  assert.equal(env.wa.current().session, null, "a new link starts from a new session");
});

test("a QR not scanned in time ends the attempt; refused and replaced links stop too", async (t) => {
  const env = await setup(t, { link: false });
  await env.parts.service.connect(true);
  env.wa.qr();
  env.wa.emit({ connection: "close", code: 408, me: null });
  await env.until(() => env.parts.config.dropped()?.reason === "expired", "the expired QR");
  assert.equal((await env.parts.service.view()).stage, "dropped");

  await env.parts.service.connect(true);
  env.wa.qr();
  env.wa.scan();
  await env.until(() => !!env.parts.config.owner(), "the owner");
  env.wa.emit({ connection: "close", code: 440, me: ME });
  await env.until(() => env.parts.config.dropped()?.reason === "replaced", "the replaced link");
  const count = env.wa.sockets.length;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(env.wa.sockets.length, count, "a replaced link isn't fought over");
});

test("nothing is lost across a restart: a message kept before the stop is answered after, a copy is dropped", async (t) => {
  const env = await setup(t);
  // Kept, then the gateway stops before the hub's next pass.
  const id = env.wa.self("remind me at five");
  await env.restart();
  assert.equal(env.wa.current().session, SESSION, "the session is read back from its seal");
  env.wa.emit({ connection: "open", me: ME });
  // WhatsApp hands the same message over again after the restart (offline delivery): the copy is dropped.
  env.wa.self("remind me at five", { id, type: "append" });
  // And one that came while Kinbot was off.
  env.wa.self("and buy milk", { type: "append" });
  await env.until(
    () => env.wa.texts().some((text) => text.includes("Atlas heard: and buy milk")),
    "the message from while it was off",
  );
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: remind me at five")), "the first");
  assert.equal(
    env.kinbot.dispatched.filter((one) => one.text === "remind me at five").length,
    1,
    "handed to the bot once",
  );
});

test("disconnect unlinks the device on the phone and forgets the session, the owner and the messages", async (t) => {
  const env = await setup(t);
  env.wa.self("hello");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: hello")), "the reply");
  const socket = env.wa.current();
  const view = await env.parts.service.disconnect();
  assert.equal(socket.loggedOut, true);
  assert.equal(view.stage, "off");
  assert.equal(view.owner, null);
  assert.equal(env.inbox().length, 0);
  await assert.rejects(readFile(env.file), { code: "ENOENT" });
});

test("the Settings routes: the risk is required, the view never carries the session, PATCH takes one choice", async (t) => {
  const env = await setup(t);
  const replies: { status: number; body: any }[] = [];
  const routes = createChannelRoutes({
    telegram: { view: async () => ({ connected: false }) } as any,
    whatsapp: env.parts.service,
    useLink: () => null,
    send: (_res, status, body) => void replies.push({ status, body }),
    readBody: async (req: any) => req.body,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const call = (method: string, pathname: string, body?: unknown) =>
    routes.handle({ method, body } as any, {} as any, new URL(`http://kinbot${pathname}`));
  await call("GET", "/api/channels");
  assert.equal(replies.at(-1)!.body.whatsapp.stage, "on");
  assert.ok(!JSON.stringify(replies.at(-1)!.body).includes(SESSION));
  await call("PATCH", "/api/channels/whatsapp", { needsYou: true, voice: false });
  assert.equal(replies.at(-1)!.status, 400);
  await call("PATCH", "/api/channels/whatsapp", { voice: false });
  assert.equal(replies.at(-1)!.body.whatsapp.voice, false);
  await call("POST", "/api/channels/whatsapp/test", {});
  await env.until(() => env.wa.texts().some((text) => text.includes("A test from Kinbot")), "the test");
  await call("POST", "/api/channels/whatsapp", {});
  assert.equal(replies.at(-1)!.status, 400, "connecting again needs the risk read too");
});

test("the adapter keeps a human pace: only the owner's chat, and a cap a day with one warning before it", async () => {
  const wa = fakeLibrary();
  let saved: string | null = null;
  const adapter = createWhatsAppAdapter({
    library: wa.library,
    vault: {
      session: () => SESSION,
      saveSession: () => {},
      sent: () => [],
      saveSent: () => {},
      media: () => null,
      saveMedia: () => {},
      linkedAt: () => null,
    },
    events: { qr: () => {}, linked: () => {}, dropped: () => {} },
    counter: { get: () => saved, set: (value) => void (saved = value) },
    t: en,
    dailyCap: 4,
    dailyWarn: 2,
  });
  adapter.start(async () => {});
  wa.emit({ connection: "open", me: ME });
  await assert.rejects(adapter.send({ chatId: FRIEND, text: "hi" }), (error: any) => error.permanent === true);
  await assert.rejects(adapter.send({ chatId: GROUP, text: "hi" }), (error: any) => error.permanent === true);
  await adapter.send({ chatId: SELF, text: "one" });
  await adapter.send({ chatId: SELF, text: "two" });
  assert.equal(wa.texts().filter((text) => /stops at 4/u.test(text)).length, 1, "one warning near the cap");
  await adapter.send({ chatId: SELF, text: "three" });
  await assert.rejects(
    adapter.send({ chatId: SELF, text: "five" }),
    (error: any) => !error.permanent && error.retryAfterMs >= 60_000,
    "over the cap a message waits for tomorrow, it isn't dropped",
  );
  assert.deepEqual(
    wa.sent.map((one) => one.jid),
    [SELF, SELF, SELF, SELF],
  );
  assert.equal(adapter.limits.buttons, false);
  await adapter.stop();
});

test("WhatsApp's marks: bold, italic, code and tables without HTML; a link keeps its address", () => {
  assert.equal(whatsappText("**Done** and *fine*, ~~old~~"), "*Done* and _fine_, ~old~");
  assert.equal(whatsappText("# Title"), "*Title*");
  assert.equal(whatsappText("See [the docs](https://example.com/a)"), "See the docs (https://example.com/a)");
  assert.equal(whatsappText("[x](javascript:alert(1))"), "[x](javascript:alert(1))");
  assert.equal(whatsappText("```js\nconst a = 1 < 2;\n```"), "```\nconst a = 1 < 2;\n```");
  assert.equal(whatsappText("| a | b |\n|---|---|\n| 1 | 22 |"), "```\na  b\n1  22\n```");
  assert.equal(whatsappText("- [x] done\n1. first"), "☑ done\n1. first");
  assert.equal(whatsappText("use `a*b*c` here"), "use `a*b*c` here");
});

test("the self message parser: wrappers opened, replies followed, files described without being fetched", () => {
  const made = selfMessage(
    {
      key: { id: "3AABC", remoteJid: SELF, fromMe: true },
      toSelf: true,
      messageTimestamp: 1_800_000_000,
      message: {
        ephemeralMessage: {
          message: {
            imageMessage: {
              caption: "look",
              mimetype: "image/jpeg",
              fileLength: 2048,
              directPath: "/i/1",
              mediaKey: "AQID",
              contextInfo: { stanzaId: "3EB04B42AA" },
            },
          },
        },
      },
    },
    ME,
  )!;
  assert.equal(made.message.text, "look");
  assert.equal(made.message.replyTo, "3EB04B42AA", "a reply to a bot's message continues that bot");
  assert.equal(made.message.media[0]!.size, 2048);
  assert.equal(made.files[0]!.ref.directPath, "/i/1");
  assert.equal(
    selfMessage({ key: { id: "x", remoteJid: SELF, fromMe: false }, toSelf: true, message: { conversation: "a" } }, ME),
    null,
  );
});

test("only the library bridge imports the real library, and only when it is asked to", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const name of [
    "channel-whatsapp.mts",
    "channel-whatsapp-config.mts",
    "channel-whatsapp-service.mts",
    "channels.mts",
    "channel-routes.mts",
  ])
    assert.doesNotMatch(readFileSync(path.join(here, name), "utf8"), /from ["']baileys["']|import\(["']baileys["']\)/u);
  const bridge = readFileSync(path.join(here, "channel-whatsapp-baileys.mts"), "utf8");
  assert.doesNotMatch(bridge, /^import [^t].*from ["']baileys["']/mu, "no import of it at load time");
  assert.match(bridge, /await import\("baileys"\)/u);
  const gateway = readFileSync(path.join(here, "gateway.mts"), "utf8");
  assert.doesNotMatch(gateway, /from ["']baileys["']/u);
});

test("replacing the vault key re-seals the WhatsApp session, and a change made during it is kept", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "kinbot-whatsapp-keys-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  const keys = path.join(root, "keys");
  const file = path.join(keys, "whatsapp.json");
  const keyFile = path.join(keys, "vault-key");
  const config = createWhatsAppConfig({ file, keyFile, writeEveryMs: 5 });
  await config.load();
  await config.startLinking();
  config.vault.saveSession(() => SESSION);
  await config.bindOwner(SELF, "Bruno");
  await config.flush();
  const oldKey = await readFile(keyFile);
  const rotation = createKeyRotation({
    dir: path.join(keys, "rotation"),
    keyFile,
    sealed: [{ id: "whatsapp", label: "The WhatsApp session", file, at: "sealed" }],
    files: [],
    tokens: () => [],
    // The library turns its keys over while the swap runs: that write waits, then lands sealed with the new key.
    hold: (work) =>
      config.exclusive(async () => {
        config.vault.saveSession(() => `${SESSION}-turned`);
        return work();
      }),
  });
  const { outcome } = await rotation.run();
  assert.equal(outcome.result, "done");
  await config.flush();
  const newKey = await readFile(keyFile);
  assert.notDeepEqual(newKey, oldKey);
  const saved = JSON.parse(await readFile(file, "utf8"));
  assert.equal((decrypt(newKey, saved.sealed) as unknown as { session: string }).session, `${SESSION}-turned`);
  assert.equal(saved.owner.id, SELF, "what sits beside the seal stays as it was");
  const again = createWhatsAppConfig({ file, keyFile });
  await again.load();
  assert.equal(again.vault.session(), `${SESSION}-turned`);
});

test("a chat with someone else never becomes a request, though Baileys puts the owner's id in remoteJidAlt", async (t) => {
  const env = await setup(t);
  // The owner writes to a friend from the phone: this device gets a copy with remoteJid = the friend, fromMe, and
  // remoteJidAlt = the owner's other id (the sender's). By phone number and by LID.
  const toFriend = env.wa.raw(FRIEND, { conversation: "to the friend, by number" });
  const toFriendLid = env.wa.raw(FRIEND_LID, { conversation: "to the friend, by LID" });
  assert.equal(toFriend.key!.remoteJidAlt, SELF_LID, "the fake says what the real decoder says");
  assert.equal(toFriendLid.key!.remoteJidAlt, SELF);
  // A message between the owner's own devices has no recipient: Baileys makes the chat the owner.
  const peer = env.wa.raw(SELF, { conversation: "synced between devices" }, { peer: true });
  env.wa.deliver([toFriend, toFriendLid, peer]);
  env.wa.self("only this one");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: only this one")), "the reply");
  assert.deepEqual(
    env.kinbot.dispatched.map((one) => one.text),
    ["only this one"],
  );
  assert.equal(env.inbox().length, 1);

  for (const me of [ME, { ...ME, lid: null }]) {
    assert.equal(selfMessage(toFriend, me), null, "the friend's chat, by number");
    assert.equal(selfMessage(toFriendLid, me), null, "the friend's chat, by LID");
    assert.equal(selfMessage(peer, me), null, "between the owner's devices");
  }
  // The self chat, both ways, with the alternate id the decoder gives it; one whose alternate is someone else is refused.
  const bySelf = env.wa.raw(SELF, { conversation: "a" });
  const bySelfLid = env.wa.raw(SELF_LID, { conversation: "a" });
  assert.ok(selfMessage(bySelf, ME) && selfMessage(bySelfLid, ME));
  assert.ok(selfMessage(bySelf, { ...ME, lid: null }), "an owner whose LID isn't known yet still reaches the bots");
  assert.equal(selfMessage({ ...bySelf, key: { ...bySelf.key, remoteJidAlt: FRIEND_LID } }, ME), null);
  assert.equal(selfMessage(env.wa.raw("status@broadcast", { conversation: "my status" }), ME), null);
  // What the owner writes to Meta AI, or a stanza with no recipient: the decoder makes the chat the owner, the bridge
  // didn't see it addressed to the owner. Unmarked counts as not.
  for (const jid of [SELF, SELF_LID]) {
    assert.equal(selfMessage(env.wa.raw(jid, { conversation: "to Meta AI" }, { toSelf: false }), ME), null);
    const { toSelf: _, ...unmarked } = env.wa.raw(jid, { conversation: "unmarked" });
    assert.equal(selfMessage(unmarked, ME), null);
  }
});

test("a message WhatsApp was told arrived is kept even when it is handed over while Kinbot stops", async (t) => {
  const env = await setup(t);
  // Baileys sends the delivery receipt, then hands the message over; the stop lands in between.
  const closing = env.wa.current();
  closing.whileClosing = () => {
    for (const listener of closing.messages)
      listener({ type: "notify", messages: [env.wa.raw(SELF, { conversation: "said as it stopped" })] });
  };
  await env.restart();
  env.wa.emit({ connection: "open", me: ME });
  await env.until(
    () => env.wa.texts().some((text) => text.includes("Atlas heard: said as it stopped")),
    "the message handed over during the stop",
  );
});

test("a message handed over while a dropped connection closes is kept, and the next connection goes on", async (t) => {
  const env = await setup(t);
  const dropped = env.wa.current();
  dropped.whileClosing = () => {
    for (const listener of dropped.messages)
      listener({ type: "notify", messages: [env.wa.raw(SELF, { conversation: "as the network went" })] });
  };
  env.wa.emit({ connection: "close", code: 428, me: ME });
  await env.until(() => env.wa.sockets.length === 3, "a new connection");
  env.wa.emit({ connection: "open", me: ME });
  await env.until(
    () => env.kinbot.dispatched.some((one) => one.text === "as the network went"),
    "the message reaching the bot",
  );
});

test("Kinbot's last messages outlive a restart: the phone can ask for one again, and its echo is no request", async (t) => {
  const env = await setup(t);
  env.wa.self("hello there");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: hello there")), "the reply");
  const reply = env.wa.sent.at(-1)!;
  await env.restart();
  assert.equal(env.wa.current().resend(reply.id), reply.text, "the phone asks for it again after the restart");
  const onDisk = await readFile(env.file, "utf8");
  assert.ok(!onDisk.includes("Atlas heard"), "kept sealed");
  env.wa.emit({ connection: "open", me: ME });
  const before = env.kinbot.dispatched.length;
  env.wa.self(reply.text, { id: reply.id });
  env.wa.self("next");
  await env.until(() => env.wa.texts().some((text) => text.includes("Atlas heard: next")), "the next reply");
  assert.equal(env.kinbot.dispatched.length, before + 1, "the echo of Kinbot's own message is skipped");
});

test("a broken session (500, 411) stops and asks to connect again; WhatsApp's restart request never loops", async (t) => {
  for (const code of [500, 411]) {
    const env = await setup(t);
    env.wa.emit({ connection: "close", code, me: ME });
    await env.until(() => !!env.parts.config.dropped(), `the drop on ${code}`);
    const view = await env.parts.service.view();
    assert.equal(view.stage, "dropped");
    assert.equal(view.dropped?.reason, "bad-session");
    assert.equal(view.unlinkOnPhone, true, "the phone still lists the device: the card says to remove it");
    const count = env.wa.sockets.length;
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(env.wa.sockets.length, count, "nothing tries again on its own");
  }

  const env = await setup(t);
  const start = env.wa.sockets.length;
  for (let round = 0; round < 6; round++) env.wa.emit({ connection: "close", code: 515, me: ME });
  assert.equal(env.wa.sockets.length, start + 3, "three restarts at once, then it waits like any other drop");
  assert.equal((await env.parts.service.view()).stage, "reconnecting");
});

test("letting go of a link WhatsApp can't be reached for tells the owner to remove Kinbot on the phone", async (t) => {
  const env = await setup(t);
  // Offline: disconnect can't unlink the device on the phone.
  env.wa.emit({ connection: "close", code: 428, me: ME });
  const socket = env.wa.current();
  let view = await env.parts.service.disconnect();
  assert.equal(socket.loggedOut, false);
  assert.equal(view.stage, "off");
  assert.equal(view.owner, null);
  assert.equal(view.unlinkOnPhone, true);
  assert.equal((await readFile(env.file, "utf8")).includes('sealed": null'), true, "nothing but the note is kept");

  // Linking again keeps saying it until the phone scans the new QR (the owner sees the list then).
  view = await env.parts.service.connect(true);
  assert.equal(view.unlinkOnPhone, true);
  env.wa.qr();
  env.wa.scan();
  await env.until(() => !!env.parts.config.owner(), "the owner");
  assert.equal((await env.parts.service.view()).unlinkOnPhone, undefined);

  // A new QR over a linked session that is offline lets that one go without reaching the phone too.
  env.wa.emit({ connection: "close", code: 428, me: ME });
  view = await env.parts.service.connect(true);
  assert.equal(view.stage, "linking");
  assert.equal(view.unlinkOnPhone, true);

  // Connected: the device is unlinked on the phone, and nothing is asked.
  env.wa.qr();
  env.wa.scan();
  await env.until(() => !!env.parts.config.owner(), "the owner again");
  view = await env.parts.service.disconnect();
  assert.equal(env.wa.current().loggedOut, true);
  assert.equal(view.unlinkOnPhone, undefined);
});

test("the session's text is made only when it is written: often-changing keys write at most every 15 s, credentials at once", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "kinbot-whatsapp-writes-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  let writes = 0;
  const file = path.join(root, "keys", "whatsapp.json");
  const config = createWhatsAppConfig({
    file,
    keyFile: path.join(root, "keys", "vault-key"),
    beforeWrite: () => void writes++,
  });
  await config.load();
  await config.startLinking();
  const before = writes;
  let made = 0;
  const session = () => (made++, SESSION);
  for (let round = 0; round < 200; round++) config.vault.saveSession(session);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(made, 0, "a key change only marks the session");
  assert.equal(writes, before, "and writes nothing yet");
  config.vault.saveSession(session, { now: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(made, 1, "new credentials: made once");
  assert.equal(writes, before + 1, "and written at once");
  config.vault.saveSession(session);
  await config.flush();
  assert.equal(made, 2, "a stop writes what is pending");
  await config.flush();
  assert.equal(writes, before + 2, "nothing pending, nothing written");
});

test("each channel stops on its own deadline: a slow WhatsApp never cuts Telegram's stop short", async () => {
  let telegramDone = false;
  const started = Date.now();
  await stopEach(
    [
      () => new Promise(() => {}),
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        telegramDone = true;
      },
    ],
    200,
  );
  assert.ok(telegramDone, "the other stop got all its time");
  assert.ok(Date.now() - started < 1_000, "and the slow one was given up on at its deadline");
  await stopEach([() => Promise.reject(new Error("boom")), async () => {}], 50);
});
