// (#74) The bridge to the real library (channel-whatsapp-baileys.mts), against a fake of the parts of Baileys it uses: the
// real one is never imported here, so no test opens a connection. The key store, the session written only when asked,
// the socket's settings, closing without losing what was read, ids, downloads and the quiet logger.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { baileysBridge, quietLogger, type BaileysParts } from "./channel-whatsapp-baileys.mts";
import { ChannelMediaError } from "./channels.mts";
import type { WaConnection, WaRawMessage } from "./channel-whatsapp.mts";

type Listener = (payload: any) => void;

/** Buffers as Baileys' BufferJSON writes them: `{ type: "Buffer", data: <base64> }`. */
const BufferJSON = {
  replacer: (_key: string, value: any) =>
    value?.type === "Buffer" && Array.isArray(value.data)
      ? { type: "Buffer", data: Buffer.from(value.data).toString("base64") }
      : value,
  reviver: (_key: string, value: any) =>
    value?.type === "Buffer" && typeof value.data === "string" ? Buffer.from(value.data, "base64") : value,
};

function fakeBaileys({ chunks = [Buffer.from("abc")], failWith = null as unknown } = {}) {
  const listeners = new Map<string, Listener[]>();
  const calls: string[] = [];
  const sent: { jid: string; content: any; options: any }[] = [];
  let config: any = null;
  /** What the library is still working on when the socket closes (a message read, its receipt sent). */
  let inFlight: Promise<void> = Promise.resolve();
  /** Where the library reads raw stanzas (`CB:message`), before it decodes them. */
  const ws = new EventEmitter();
  const socket = {
    ws,
    ev: {
      on(name: string, listener: Listener) {
        listeners.set(name, [...(listeners.get(name) ?? []), listener]);
      },
    },
    async connect() {
      calls.push("connect");
    },
    async disconnect() {
      calls.push("disconnect");
    },
    messageMutex: {
      async mutex(key: string | (() => Promise<void>), task?: () => Promise<void>) {
        if (typeof key === "function") throw new Error("the unkeyed form is deprecated in Baileys");
        await inFlight;
        calls.push(`drained ${key}`);
        return task!();
      },
    },
    async end() {
      calls.push("end");
      listeners.clear();
    },
    async logout() {
      calls.push("logout");
    },
    async sendMessage(jid: string, content: any, options: any) {
      sent.push({ jid, content, options });
    },
  };
  const parts = {
    BufferJSON,
    initAuthCreds: () => ({ fresh: true }),
    makeWASocket: (made: any) => ((config = made), socket),
    proto: { Message: { AppStateSyncKeyData: { fromObject: (value: object) => ({ converted: true, ...value }) } } },
    Browsers: { appropriate: (name: string) => [name, "Chrome", "1"] },
    generateMessageIDV2: (user?: string) => `3EB0ID-${user ?? "none"}`,
    async downloadContentFromMessage() {
      if (failWith) throw failWith;
      return (async function* () {
        for (const chunk of chunks) yield chunk;
      })();
    },
  } as unknown as BaileysParts;
  return {
    parts,
    calls,
    sent,
    config: () => config,
    emit: (name: string, payload: unknown) => {
      for (const listener of listeners.get(name) ?? []) listener(payload);
    },
    /** A message stanza arrives, as WhatsApp sent it. */
    stanza: (attrs: Record<string, string>) => ws.emit("CB:message", { tag: "message", attrs, content: [] }),
    hold(work: Promise<void>) {
      inFlight = work;
    },
  };
}

const savedSession = JSON.stringify(
  {
    creds: { me: { id: "5511987654321:7@s.whatsapp.net", lid: "123456789012345:7@lid", name: "Bruno" } },
    keys: {
      session: { "5511987654321.0": { type: "Buffer", data: Buffer.from("signal").toString("base64") } },
      "app-state-sync-key": { AAAA: { keyData: "k" } },
    },
  },
  null,
  0,
);

function open(fake: ReturnType<typeof fakeBaileys>, session: string | null = savedSession) {
  const saves: { make: () => string; now: boolean }[] = [];
  const lines: string[] = [];
  const library = baileysBridge(fake.parts);
  const socket = library.open({
    session,
    saveSession: (make, options) => void saves.push({ make, now: options?.now === true }),
    resend: (id) => (id === "known" ? "the text again" : null),
    log: (line) => lines.push(line),
  });
  return { library, socket, saves, lines };
}

test("the key store reads the saved session, converts app-state keys, and only marks the session when keys change", async () => {
  const fake = fakeBaileys();
  const { saves } = open(fake);
  const keys = fake.config().auth.keys;
  const found = await keys.get("session", ["5511987654321.0", "missing"]);
  assert.deepEqual(Object.keys(found), ["5511987654321.0"], "what isn't there isn't returned");
  assert.ok(Buffer.isBuffer(found["5511987654321.0"]), "buffers come back as buffers");
  const appState = await keys.get("app-state-sync-key", ["AAAA"]);
  assert.equal(appState.AAAA.converted, true, "app-state keys are made into the library's own type");

  for (let round = 0; round < 50; round++)
    await keys.set({ "pre-key": { [String(round)]: { round } }, session: { "5511987654321.0": null } });
  assert.equal(saves.length, 50);
  assert.ok(
    saves.every((one) => !one.now),
    "a key change is never written at once",
  );
  const back = JSON.parse(saves.at(-1)!.make(), BufferJSON.reviver);
  assert.equal(back.keys["pre-key"]["49"].round, 49);
  assert.equal(back.keys.session["5511987654321.0"], undefined, "a key set to null is gone");

  fake.emit("creds.update", { me: { id: "5511987654321:9@s.whatsapp.net" } });
  assert.equal(saves.at(-1)!.now, true, "the account's own credentials are written at once");
  assert.equal(JSON.parse(saves.at(-1)!.make()).creds.me.id, "5511987654321:9@s.whatsapp.net");
});

test("the socket is told: no history, no online, no link previews, its own sends not echoed; resends by id", async () => {
  const fake = fakeBaileys();
  open(fake, null);
  const config = fake.config();
  assert.equal(config.auth.creds.fresh, true, "a new link starts from new credentials");
  assert.equal(config.markOnlineOnConnect, false);
  assert.equal(config.syncFullHistory, false);
  assert.equal(config.shouldSyncHistoryMessage(), false);
  assert.equal(config.emitOwnEvents, false);
  assert.equal(config.generateHighQualityLinkPreview, false);
  assert.equal(config.autoConnect, false, "the socket never ends itself (and drops its listeners) when the link drops");
  assert.equal(config.reconnect, false, "the adapter decides when to connect again");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(fake.calls, ["connect"], "and connects once, after the caller's listeners are on");
  assert.deepEqual(await config.getMessage({ id: "known" }), { conversation: "the text again" });
  assert.equal(await config.getMessage({ id: "other" }), undefined);
});

test("connection updates carry the QR, the account and WhatsApp's code; ids are the library's; text has no preview", async () => {
  const fake = fakeBaileys();
  const { socket } = open(fake);
  const updates: WaConnection[] = [];
  socket.onConnection((update) => updates.push(update));
  fake.emit("connection.update", { qr: "2@qr" });
  fake.emit("connection.update", { connection: "open" });
  fake.emit("connection.update", { connection: "close", lastDisconnect: { error: { output: { statusCode: 401 } } } });
  assert.equal(updates[0]!.qr, "2@qr");
  assert.equal(updates[1]!.connection, "open");
  assert.equal(updates[1]!.me?.id, "5511987654321:7@s.whatsapp.net");
  assert.equal(updates[2]!.code, 401);

  assert.equal(socket.newId(), "3EB0ID-5511987654321:7@s.whatsapp.net");
  await socket.sendText("5511987654321@s.whatsapp.net", "hi", "3EB0X");
  assert.deepEqual(fake.sent, [
    {
      jid: "5511987654321@s.whatsapp.net",
      content: { text: "hi", linkPreview: null },
      options: { messageId: "3EB0X" },
    },
  ]);
});

test("closing stops reading first, lets what was already read reach Kinbot, then ends the socket", async () => {
  const fake = fakeBaileys();
  const { socket } = open(fake);
  const got: WaRawMessage[] = [];
  socket.onMessages(({ messages }) => got.push(...messages));
  await new Promise((resolve) => setImmediate(resolve));
  fake.calls.length = 0;
  let finish!: () => void;
  // A message in the owner's chat is being decrypted: its receipt went out, the library hands it over when it is done.
  fake.stanza({ id: "late", from: "5511987654321:3@s.whatsapp.net", recipient: "5511987654321@s.whatsapp.net" });
  fake.hold(
    new Promise<void>((resolve) => (finish = resolve)).then(() =>
      fake.emit("messages.upsert", { type: "notify", messages: [{ key: { id: "late" } }] }),
    ),
  );
  const closed = socket.close();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(fake.calls, ["disconnect"], "the socket isn't ended while a message is on its way");
  finish();
  await closed;
  assert.deepEqual(
    fake.calls,
    ["disconnect", "drained 5511987654321@s.whatsapp.net", "end"],
    "the owner's chat is waited for, under the key the library queues it by",
  );
  assert.deepEqual(
    got.map((one) => [one.key?.id, one.toSelf]),
    [["late", true]],
  );
});

test("a download stops past its size, and a file WhatsApp no longer has is said so; other errors pass", async () => {
  const media = { kind: "document" as const, directPath: "/d/1", url: null, mediaKey: "AQID" };
  const small = fakeBaileys({ chunks: [Buffer.from("ab"), Buffer.from("cd")] });
  assert.equal((await baileysBridge(small.parts).download(media, 10)).toString(), "abcd");
  await assert.rejects(
    baileysBridge(fakeBaileys({ chunks: [Buffer.alloc(6), Buffer.alloc(6)] }).parts).download(media, 10),
    (error: unknown) => error instanceof ChannelMediaError && (error as any).tooBig === true,
  );
  for (const gone of [{ output: { statusCode: 404 } }, { output: { statusCode: 410 } }, { status: 403 }])
    await assert.rejects(
      baileysBridge(fakeBaileys({ failWith: Object.assign(new Error("x"), gone) }).parts).download(media, 10),
      (error: unknown) => error instanceof ChannelMediaError && !(error as any).tooBig,
    );
  const broken = Object.assign(new Error("server error"), { output: { statusCode: 500 } });
  await assert.rejects(baileysBridge(fakeBaileys({ failWith: broken }).parts).download(media, 10), broken);
});

test("the library's logger says only an error's words, once a minute, never the data with it", () => {
  const lines: string[] = [];
  const logger = quietLogger((line) => lines.push(line));
  logger.info({ text: "a private message" }, "received");
  logger.warn({ text: "a private message" }, "warned");
  logger.debug("noise");
  logger.error({ text: "a private message", key: "secret" }, "failed to decrypt");
  logger.error({ text: "another" }, "failed to decrypt");
  logger.child().fatal("closed");
  assert.deepEqual(lines, ["channels: whatsapp library: failed to decrypt", "channels: whatsapp library: closed"]);
  assert.ok(!lines.join().includes("private"));
});

test("each message says whether its stanza went from the owner to the owner, and an id seen elsewhere stays refused", () => {
  const fake = fakeBaileys();
  const { socket } = open(fake);
  const got: WaRawMessage[] = [];
  socket.onMessages(({ messages }) => got.push(...messages));
  const phone = "5511987654321:0@s.whatsapp.net";
  const lid = "123456789012345:0@lid";
  fake.stanza({ id: "self-pn", from: phone, recipient: "5511987654321@s.whatsapp.net" });
  fake.stanza({ id: "self-lid", from: lid, recipient: "123456789012345@lid", addressing_mode: "lid" });
  fake.stanza({ id: "meta-ai", from: phone, recipient: "867051314767696@bot" });
  fake.stanza({ id: "no-recipient", from: phone });
  fake.stanza({ id: "peer", from: phone, recipient: "5511987654321@s.whatsapp.net", category: "peer" });
  fake.stanza({ id: "friend", from: phone, recipient: "5511900000001@s.whatsapp.net" });
  fake.stanza({ id: "from-friend", from: "5511900000001@s.whatsapp.net", recipient: "5511987654321@s.whatsapp.net" });
  fake.stanza({ id: "twice", from: phone, recipient: "5511900000001@s.whatsapp.net" });
  fake.stanza({ id: "twice", from: phone, recipient: "5511987654321@s.whatsapp.net" });
  const ids = ["self-pn", "self-lid", "meta-ai", "no-recipient", "peer", "friend", "from-friend", "twice", "unseen"];
  fake.emit("messages.upsert", { type: "notify", messages: ids.map((id) => ({ key: { id } })) });
  assert.deepEqual(Object.fromEntries(got.map((one) => [one.key!.id, one.toSelf])), {
    "self-pn": true,
    "self-lid": true,
    "meta-ai": false,
    "no-recipient": false,
    peer: false,
    friend: false,
    "from-friend": false,
    twice: false,
    unseen: false,
  });
});
