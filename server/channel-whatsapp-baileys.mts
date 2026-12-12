// (#74) The real WhatsApp library behind `WhatsAppLibrary`: Baileys (github.com/WhiskeySockets/Baileys, MIT), pinned in
// server/package.json. Loaded with a dynamic import when the gateway runs WhatsApp, never by the tests, so a test can't
// open a connection to WhatsApp.
//
// What it is told: no history sync, no "online" on connect, no link previews (nothing fetched from a link in a reply), its
// own sent messages not echoed back, and a logger that writes only its errors, without their data (which can carry text).
// The session (its keys) is one JSON string handed to `saveSession`, which seals it (channel-whatsapp-config.mts).
import { ChannelMediaError } from "./channels.mts";
import type { WaConnection, WaMediaRef, WaSocket, WhatsAppLibrary } from "./channel-whatsapp.mts";

type Baileys = typeof import("baileys");

const quiet = () => {};

/** Baileys' logger, quiet: an error says only its message, once a minute at most for the same words. */
function quietLogger(log: (line: string) => void) {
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

export async function loadBaileys(): Promise<WhatsAppLibrary> {
  const lib: Baileys = await import("baileys");
  const { BufferJSON, initAuthCreds, makeWASocket, proto, Browsers, downloadContentFromMessage } = lib;
  return {
    open({ session, saveSession, resend, log }): WaSocket {
      const saved = session
        ? (JSON.parse(session, BufferJSON.reviver) as { creds: any; keys: Record<string, Record<string, unknown>> })
        : null;
      const creds = saved?.creds ?? initAuthCreds();
      const keys: Record<string, Record<string, unknown>> = saved?.keys ?? {};
      const save = () => saveSession(JSON.stringify({ creds, keys }, BufferJSON.replacer));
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
      socket.ev.on("creds.update", (update) => {
        Object.assign(creds, update);
        save();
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
          socket.ev.on("messages.upsert", ({ type, messages }) => listener({ type, messages: messages as any }));
        },
        async sendText(jid, text, id) {
          await socket.sendMessage(jid, { text, linkPreview: null }, { messageId: id });
        },
        async logout() {
          await socket.logout();
        },
        end() {
          try {
            socket.end(undefined);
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
