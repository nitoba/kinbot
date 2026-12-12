// (#74) The real WhatsApp library behind `WhatsAppLibrary`: Baileys (github.com/WhiskeySockets/Baileys, MIT), pinned in
// server/package.json. Loaded with a dynamic import when the gateway runs WhatsApp, never by the tests, so a test can't
// open a connection to WhatsApp.
//
// What it is told: no history sync, no "online" on connect, no link previews (nothing fetched from a link in a reply), its
// own sent messages not echoed back, and a logger that writes only its errors, without their data (which can carry text).
// The session (its keys) is one JSON string, made only when `saveSession`'s writer asks for it (channel-whatsapp-config.mts
// seals it): a busy number's session reaches megabytes and its keys change with every message, so a change only marks it.
// Ids are the library's own kind (`generateMessageIDV2`), so nothing marks a message as sent by Kinbot.
//
// Which chat a message the owner wrote went to is read here, from the stanza as it arrives: the library's decoder makes
// the chat the owner whenever a stanza has no `recipient`, or one it doesn't count (the Meta AI chat, `…@bot`), and then
// drops the recipient from what it hands over. So each message is handed over with `toSelf`: its stanza came from the
// owner and was addressed to the owner. A message whose stanza wasn't seen is not.
import { ChannelMediaError } from "./channels.mts";
import {
  bareJid,
  type WaConnection,
  type WaMediaRef,
  type WaSocket,
  type WhatsAppLibrary,
} from "./channel-whatsapp.mts";

type Baileys = typeof import("baileys");
/** What the bridge uses of the library (a test hands in a fake of these). */
export type BaileysParts = Pick<
  Baileys,
  | "BufferJSON"
  | "initAuthCreds"
  | "makeWASocket"
  | "proto"
  | "Browsers"
  | "downloadContentFromMessage"
  | "generateMessageIDV2"
>;

const quiet = (..._args: unknown[]) => {};

/** Baileys' logger, quiet: an error says only its message, once a minute at most for the same words. */
export function quietLogger(log: (line: string) => void) {
  const said = new Map<string, number>();
  const error = (obj: unknown, msg?: string) => {
    const words = (typeof obj === "string" ? obj : (msg ?? "")).slice(0, 160);
    if (!words) return;
    const at = Date.now();
    if (at - (said.get(words) ?? 0) < 60_000) return;
    said.set(words, at);
    if (said.size > 100) said.delete(said.keys().next().value!);
    log(`channels: whatsapp library: ${words}`);
  };
  const logger = {
    level: "error",
    child: () => logger,
    trace: quiet,
    debug: quiet,
    info: quiet,
    warn: quiet,
    error,
    fatal: error,
  };
  return logger;
}

/** WhatsApp's code for why the link closed (Baileys puts it in a Boom error). */
const codeOf = (error: unknown) =>
  (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode ?? null;

/** How long a close waits for the messages already read to be handed over. */
const DRAIN_MS = 1_500;
/** Stanza ids remembered for `toSelf`: far more than a batch in flight. */
const STANZAS_KEPT = 2_000;

/** A stanza's attributes, as the library's binary node carries them. */
type StanzaAttrs = Record<string, string | undefined>;

export async function loadBaileys(): Promise<WhatsAppLibrary> {
  return baileysBridge(await import("baileys"));
}

export function baileysBridge(lib: BaileysParts): WhatsAppLibrary {
  const { BufferJSON, initAuthCreds, makeWASocket, proto, Browsers, downloadContentFromMessage, generateMessageIDV2 } =
    lib;
  return {
    open({ session, saveSession, resend, log }): WaSocket {
      const saved = session
        ? (JSON.parse(session, BufferJSON.reviver) as { creds: any; keys: Record<string, Record<string, unknown>> })
        : null;
      const creds = saved?.creds ?? initAuthCreds();
      const keys: Record<string, Record<string, unknown>> = saved?.keys ?? {};
      const sessionText = () => JSON.stringify({ creds, keys }, BufferJSON.replacer);
      const save = (now = false) => saveSession(sessionText, { now });
      const socket = makeWASocket({
        auth: {
          creds,
          keys: {
            get: async (type: string, ids: string[]) => {
              const found: Record<string, any> = {};
              for (const id of ids) {
                const value = keys[type]?.[id];
                if (value === undefined || value === null) continue;
                found[id] =
                  type === "app-state-sync-key" ? proto.Message.AppStateSyncKeyData.fromObject(value as object) : value;
              }
              return found;
            },
            set: async (data: Record<string, Record<string, unknown>>) => {
              for (const type of Object.keys(data)) {
                keys[type] ??= {};
                for (const [id, value] of Object.entries(data[type] ?? {})) {
                  if (value === null || value === undefined) delete keys[type]![id];
                  else keys[type]![id] = value;
                }
              }
              save();
            },
          } as any,
        },
        logger: quietLogger(log) as any,
        // The socket doesn't end itself when the link drops (Baileys' default does, and drops its listeners with it, so
        // a message already acknowledged to WhatsApp and still on its way would be lost): `close` below ends it, after
        // the queue is drained. Nor does it reconnect by itself: the adapter decides that.
        autoConnect: false,
        reconnect: false,
        browser: Browsers.appropriate("Kinbot"),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        shouldSyncHistoryMessage: () => false,
        emitOwnEvents: false,
        generateHighQualityLinkPreview: false,
        getMessage: async (key) => {
          const text = key.id ? resend(key.id) : null;
          return text ? { conversation: text } : undefined;
        },
      });
      // After the caller has its listeners on (they are added right after `open` returns).
      void Promise.resolve()
        .then(() => socket.connect())
        .catch(() => {});
      // Each message stanza, before the library decodes it: whether it went from the owner to the owner's own chat. Put
      // first, so the verdict is there before the library can hand the message over. An id seen once on any other stanza
      // stays refused.
      const toSelf = new Map<string, boolean>();
      /** The exact chat keys the library queues the owner's own messages under (the stanza's `recipient`). */
      const selfChats = new Set<string>();
      const owner = (jid: string | undefined) => {
        const bare = bareJid(jid);
        return !!bare && (bare === bareJid(creds.me?.id) || bare === bareJid(creds.me?.lid));
      };
      const ws = socket.ws as { prependListener?: (event: string, listener: (node: any) => void) => unknown };
      ws.prependListener?.("CB:message", (node: { attrs?: StanzaAttrs } | undefined) => {
        const attrs = node?.attrs ?? {};
        const id = attrs.id;
        if (!id) return;
        const self =
          owner(attrs.from) &&
          owner(attrs.recipient) &&
          !attrs.participant &&
          attrs.category !== "peer" &&
          toSelf.get(id) !== false;
        toSelf.delete(id);
        toSelf.set(id, self);
        if (toSelf.size > STANZAS_KEPT) toSelf.delete(toSelf.keys().next().value!);
        if (self && selfChats.size < 8) selfChats.add(attrs.recipient!);
      });
      socket.ev.on("creds.update", (update) => {
        Object.assign(creds, update);
        save(true);
      });
      const me = () =>
        creds.me?.id ? { id: String(creds.me.id), lid: creds.me.lid ?? null, name: creds.me.name ?? null } : null;
      return {
        onConnection(listener) {
          socket.ev.on("connection.update", (update) => {
            const said: WaConnection = { me: me() };
            if (update.qr) said.qr = update.qr;
            if (update.connection) said.connection = update.connection;
            if (update.connection === "close") said.code = codeOf(update.lastDisconnect?.error);
            listener(said);
          });
        },
        onMessages(listener) {
          socket.ev.on("messages.upsert", ({ type, messages }) =>
            listener({
              type,
              messages: messages.map((message) => ({
                ...(message as any),
                toSelf: !!message.key?.id && toSelf.get(message.key.id) === true,
              })),
            }),
          );
        },
        newId: () => generateMessageIDV2(creds.me?.id),
        async sendText(jid, text, id) {
          await socket.sendMessage(jid, { text, linkPreview: null }, { messageId: id });
        },
        async logout() {
          await socket.logout();
        },
        async close() {
          // The connection closes first (nothing new is read, the listeners stay); then what was already read, and told
          // to WhatsApp as arrived, finishes going through the library's queue to `messages.upsert`; then the socket ends.
          // Only the owner's own chat is waited for (the library queues by chat): anything else is dropped anyway.
          try {
            await socket.disconnect();
          } catch {}
          await Promise.race([
            Promise.resolve()
              .then(() => Promise.all([...selfChats].map((chat) => socket.messageMutex.mutex(chat, async () => {}))))
              // The library hands a batch over once the task that read it returned.
              .then(() => new Promise((resolve) => setImmediate(resolve)))
              .catch(() => {}),
            new Promise((resolve) => setTimeout(resolve, DRAIN_MS).unref?.()),
          ]);
          try {
            await socket.end(undefined);
          } catch {}
        },
      };
    },
    async download(media: WaMediaRef, maxBytes: number) {
      let stream: AsyncIterable<Buffer>;
      try {
        stream = await downloadContentFromMessage(
          { mediaKey: Buffer.from(media.mediaKey, "base64"), directPath: media.directPath, url: media.url },
          media.kind,
        );
      } catch (error) {
        // Gone from WhatsApp's servers (404, 410) or refused (403): it won't come later either.
        const code = codeOf(error) ?? (error as { status?: number }).status ?? null;
        if (code === 403 || code === 404 || code === 410)
          throw new ChannelMediaError("WhatsApp no longer has that file.");
        throw error;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > maxBytes) throw new ChannelMediaError("That file is too big to pass on.", { tooBig: true });
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },
  };
}
