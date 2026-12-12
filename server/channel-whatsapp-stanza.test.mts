// (#74) Which stanzas reach the bots, through Baileys' own decoder: the real `decodeMessageNode` and `cleanMessage` turn
// each stanza into the message the library hands over (no socket, no connection: only those two functions run), the
// bridge marks it from the stanza, and `selfMessage` decides. The decoder makes the chat the owner for a stanza the owner
// wrote to Meta AI (`recipient: …@bot`) and for one with no recipient at all: neither may become a request.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { cleanMessage, decodeMessageNode } from "baileys";
import { baileysBridge, type BaileysParts } from "./channel-whatsapp-baileys.mts";
import { selfMessage, type WaRawMessage } from "./channel-whatsapp.mts";

const ME = { id: "5511987654321:7@s.whatsapp.net", lid: "123456789012345:7@lid", name: "Bruno" };
const PHONE = "5511987654321:0@s.whatsapp.net";
const PHONE_LID = "123456789012345:0@lid";
const SELF = "5511987654321@s.whatsapp.net";
const SELF_LID = "123456789012345@lid";
const FRIEND = "5511900000001@s.whatsapp.net";
const META_AI = "867051314767696@bot";

/** The bridge over a socket whose stanzas go through the real decoder, as the library's message handler does. */
function realDecoderSocket() {
  const ws = new EventEmitter();
  const upsert: ((payload: unknown) => void)[] = [];
  const socket = {
    ws,
    ev: {
      on(name: string, listener: (payload: unknown) => void) {
        if (name === "messages.upsert") upsert.push(listener);
      },
    },
    async connect() {},
  };
  // The library's own `CB:message` listener, on first (the bridge puts its own in front of it).
  ws.on("CB:message", (node) => {
    let decoded;
    try {
      decoded = decodeMessageNode(node, ME.id, ME.lid);
    } catch {
      return; // the library refuses it before anything is handed over
    }
    const message = { ...decoded.fullMessage, message: { conversation: `text of ${node.attrs.id}` } };
    cleanMessage(message as any, ME.id, ME.lid);
    queueMicrotask(() => {
      for (const listener of upsert) listener({ type: "notify", messages: [message] });
    });
  });
  const parts = {
    BufferJSON: { replacer: (_: string, value: unknown) => value, reviver: (_: string, value: unknown) => value },
    initAuthCreds: () => ({}),
    makeWASocket: () => socket,
    proto: {},
    Browsers: { appropriate: (name: string) => [name, "Chrome", "1"] },
    generateMessageIDV2: () => "3EB0",
    downloadContentFromMessage: async () => (async function* () {})(),
  } as unknown as BaileysParts;
  const bridge = baileysBridge(parts).open({
    session: JSON.stringify({ creds: { me: ME }, keys: {} }),
    saveSession: () => {},
    resend: () => null,
    log: () => {},
  });
  const got: WaRawMessage[] = [];
  bridge.onMessages(({ messages }) => got.push(...messages));
  return {
    got,
    async stanza(attrs: Record<string, string>) {
      ws.emit("CB:message", {
        tag: "message",
        attrs: { type: "text", t: String(Math.floor(Date.now() / 1000)), ...attrs },
      });
      await new Promise((resolve) => setImmediate(resolve));
      return got.find((one) => one.key?.id === attrs.id) ?? null;
    },
  };
}

test("the real decoder makes the Meta AI chat and a stanza with no recipient the owner's; neither reaches the bots", async () => {
  const wa = realDecoderSocket();
  const refused: Record<string, string>[] = [
    // The owner writes to Meta AI on the phone, by number and by LID.
    { id: "meta-pn", from: PHONE, recipient: META_AI },
    { id: "meta-lid", from: PHONE_LID, recipient: META_AI, addressing_mode: "lid", sender_pn: PHONE },
    // A stanza from the owner with no recipient, and not marked as between the owner's devices.
    { id: "bare-pn", from: PHONE, sender_lid: PHONE_LID },
    { id: "bare-lid", from: PHONE_LID, addressing_mode: "lid", sender_pn: PHONE },
  ];
  for (const attrs of refused) {
    const raw = await wa.stanza(attrs);
    assert.ok(raw, `${attrs.id}: the library hands it over`);
    assert.equal(raw.key?.fromMe, true, `${attrs.id}: as the owner's`);
    assert.ok(
      [SELF, SELF_LID].includes(raw.key?.remoteJid ?? ""),
      `${attrs.id}: in the owner's own chat, says the decoder`,
    );
    assert.equal(raw.toSelf, false, `${attrs.id}: the bridge saw where it went`);
    assert.equal(selfMessage(raw, ME), null, `${attrs.id}: not a request`);
  }
  // The owner to a friend: refused as before.
  const friend = await wa.stanza({ id: "friend", from: PHONE, recipient: FRIEND, sender_lid: PHONE_LID });
  assert.equal(selfMessage(friend!, ME), null);
});

test("the self chat still reaches the bots through the real decoder, by number and by LID, from any of the owner's devices", async () => {
  const wa = realDecoderSocket();
  const accepted: Record<string, string>[] = [
    { id: "self-pn", from: PHONE, recipient: SELF, sender_lid: PHONE_LID },
    { id: "self-pn-device", from: "5511987654321:12@s.whatsapp.net", recipient: SELF },
    { id: "self-lid", from: PHONE_LID, recipient: SELF_LID, addressing_mode: "lid", sender_pn: PHONE },
  ];
  for (const attrs of accepted) {
    const raw = await wa.stanza(attrs);
    assert.equal(raw?.toSelf, true, attrs.id);
    const made = selfMessage(raw!, ME);
    assert.ok(made, `${attrs.id}: a request`);
    assert.equal(made.message.chatId, SELF);
    assert.equal(made.message.text, `text of ${attrs.id}`);
  }
  // Someone else writing to the owner, with the owner as recipient: the library refuses it, nothing is handed over.
  assert.equal(await wa.stanza({ id: "forged", from: FRIEND, recipient: SELF }), null);
});
