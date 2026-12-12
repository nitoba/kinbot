// (#74) WhatsApp on the owner's own number, as a linked device (like WhatsApp Web), through an unofficial library (Baileys,
// channel-whatsapp-baileys.mts). Owner decision 2026-12-12: the free route, with the ban risk said before connecting.
//
// Who the owner is: the account that scanned the QR. Only what the owner writes in their own chat ("Message yourself")
// becomes a request; other people, groups, status and broadcasts are dropped here, before the hub, so nothing of them is
// kept. Replies go back to that same chat, and nowhere else: `send` refuses any other chat. The pace stays a person's:
// seconds between messages, a cap a day, no read receipts, no "online", no "typing", no link previews.
//
// The library is behind `WhatsAppLibrary`, so tests drive a fake one and the real one is loaded (and opens a connection)
// only when the gateway runs WhatsApp.
import type { MessageKey, Params } from "../shared/i18n/index.mts";
import { whatsappText } from "./channel-text.mts";
import type { AdapterStatus, ChannelAdapter, InboundMedia, InboundMessage } from "./channels.mts";
import { ChannelMediaError, ChannelSendError } from "./channels.mts";

/** The linked account: its phone number's id and its LID (WhatsApp's other id for the same person), with its name. */
export type WaMe = { id: string; lid?: string | null; name?: string | null };

/** What the library says of the link: a QR to scan, open, or closed with WhatsApp's code. */
export type WaConnection = {
  connection?: "connecting" | "open" | "close";
  qr?: string;
  code?: number | null;
  me?: WaMe | null;
};

/**
 * A message as the library hands it over (Baileys' `WAMessage`, or a test's copy of one). As Baileys 7.2.0 decodes it
 * (Utils/decode-wa-message.js): `remoteJid` is the chat (for a message the owner wrote, the person it went to);
 * `remoteJidAlt` is the *sender's* other id (LID or phone), so on everything the owner writes, to anyone, it is the
 * owner; `category: "peer"` marks a message between the owner's own devices (history and app-state sync, keys), which
 * has no chat at all. When a stanza has no `recipient`, or one the decoder doesn't count (the Meta AI chat, `…@bot`), the
 * decoder makes the chat the owner too, then drops the recipient: so `toSelf`, from the bridge, says what the stanza
 * itself said.
 */
export type WaRawMessage = {
  key?: {
    id?: string | null;
    remoteJid?: string | null;
    remoteJidAlt?: string | null;
    fromMe?: boolean | null;
  } | null;
  category?: string | null;
  broadcast?: boolean | null;
  statusKind?: string | null;
  isGroupStatus?: boolean | null;
  messageTimestamp?: number | { toNumber(): number } | null;
  pushName?: string | null;
  message?: Record<string, any> | null;
  /** The bridge saw this message's stanza come from the owner, addressed to the owner. Anything else isn't the self chat. */
  toSelf?: boolean | null;
};

/** What the library needs to fetch a received file again: WhatsApp's address of it and the key that opens it. */
export type WaMediaRef = {
  kind: "image" | "video" | "audio" | "document";
  directPath: string | null;
  url: string | null;
  /** Base64. */
  mediaKey: string;
};

export interface WaSocket {
  onConnection(listener: (update: WaConnection) => void): void;
  onMessages(listener: (batch: { type: string; messages: WaRawMessage[] }) => void): void;
  /** A new message id, made the way the library makes its own: nothing in it says Kinbot sent it. */
  newId(): string;
  /** Sends plain text under the id Kinbot chose, with no link preview. */
  sendText(jid: string, text: string, id: string): Promise<void>;
  /** Unlinks this device on the phone too. */
  logout(): Promise<void>;
  /**
   * Stops reading from WhatsApp, lets what was already read reach `onMessages` (WhatsApp was told it arrived, and won't
   * send it again), then ends the socket.
   */
  close(): Promise<void>;
}

export interface WhatsAppLibrary {
  /** A socket over the saved session (null: a new one, linked by QR). Every change to the session goes to `saveSession`. */
  open(options: {
    session: string | null;
    /**
     * The session changed: `session` makes its text, called only when it is written down (the session grows to megabytes
     * on a busy number, and its keys turn over with every message). `now`: the account's own credentials changed, so it
     * is written at once.
     */
    saveSession: (session: () => string, options?: { now?: boolean }) => void;
    /** The text of a message Kinbot sent, when the phone asks for it again (it couldn't read it). */
    resend: (id: string) => string | null;
    log: (line: string) => void;
  }): WaSocket;
  /** A received file's bytes, at most `maxBytes` (`ChannelMediaError` past it, or when WhatsApp no longer has it). */
  download(media: WaMediaRef, maxBytes: number): Promise<Buffer>;
}

/** Where the adapter keeps what must outlive a restart, sealed by the caller (channel-whatsapp-config.mts). */
export type WaVault = {
  session(): string | null;
  saveSession(session: () => string, options?: { now?: boolean }): void;
  /** Kinbot's last messages, by id (sealed): the phone may ask for one again after a restart. */
  sent(): [string, string][];
  saveSent(id: string, text: string): void;
  media(id: string): WaMediaRef | null;
  saveMedia(id: string, ref: WaMediaRef): void;
  /** When this number was linked: anything older is history, not a request. */
  linkedAt(): string | null;
};

export type WaDropReason = "logged-out" | "refused" | "replaced" | "expired" | "bad-session";

/** WhatsApp asks for a new connection right after the QR is scanned; more of them in a row than this is a fault. */
const MAX_RESTARTS = 3;

/** WhatsApp shows long texts whole, behind "Read more": fewer, bigger pieces read like a person writing. */
const MAX_TEXT = 6_000;
const MAX_RENDERED = 8_000;
export const DAILY_CAP = 200;
export const DAILY_WARN = 150;

/** `5511…:12@s.whatsapp.net` → `5511…@s.whatsapp.net`: the person, not one of their devices. */
export const bareJid = (jid: string | null | undefined) => {
  if (!jid) return "";
  const at = jid.indexOf("@");
  if (at < 0) return jid;
  return `${jid.slice(0, at).split(":")[0]}${jid.slice(at)}`;
};

const toNumber = (value: unknown) =>
  value && typeof value === "object" && "toNumber" in value
    ? (value as { toNumber(): number }).toNumber()
    : Number(value ?? NaN);
const base64 = (value: unknown) =>
  typeof value === "string" ? value : value instanceof Uint8Array ? Buffer.from(value).toString("base64") : "";
const sizeOf = (value: unknown) => {
  const size = toNumber(value);
  return Number.isFinite(size) && size >= 0 ? size : null;
};

/** The message inside WhatsApp's wrappers (disappearing, view once, a document with a caption). */
function unwrap(message: Record<string, any> | null | undefined): Record<string, any> | null {
  let inner = message ?? null;
  for (let depth = 0; inner && depth < 5; depth++) {
    const next =
      inner.ephemeralMessage?.message ??
      inner.viewOnceMessage?.message ??
      inner.viewOnceMessageV2?.message ??
      inner.viewOnceMessageV2Extension?.message ??
      inner.documentWithCaptionMessage?.message;
    if (!next) break;
    inner = next;
  }
  return inner;
}

/**
 * The owner's message to themselves, as the hub reads it; null for anything else: another chat, a group, status, a
 * message Kinbot sent, an edit, a reaction, a sticker, or what came before the number was linked. A file is described
 * here and fetched only later (`media`), after its size is checked.
 */
export function selfMessage(
  raw: WaRawMessage,
  me: WaMe,
  { linkedAt = null, sent }: { linkedAt?: string | null; sent?: { has(id: string): boolean } } = {},
): { message: InboundMessage; files: { id: string; ref: WaMediaRef }[] } | null {
  const key = raw.key;
  const id = key?.id ?? "";
  if (!key || !id || key.fromMe !== true || raw.toSelf !== true) return null;
  // Between the owner's own devices (no chat), or a status or a broadcast list the owner wrote: none is the self chat.
  if (raw.category === "peer" || raw.broadcast || raw.statusKind || raw.isGroupStatus) return null;
  if (sent?.has(id)) return null;
  const self = new Set([bareJid(me.id), bareJid(me.lid)].filter(Boolean));
  // The chat decides: `remoteJid` must be the owner. `remoteJidAlt` is the sender's other id, the owner on whatever the
  // owner writes to a friend too, so it only confirms (when the owner's id of that kind is known), never admits.
  if (!self.has(bareJid(key.remoteJid))) return null;
  const alt = bareJid(key.remoteJidAlt);
  if (alt && !self.has(alt) && (!alt.endsWith("@lid") || me.lid)) return null;
  const seconds = toNumber(raw.messageTimestamp);
  const sentAt = Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
  if (linkedAt && sentAt.getTime() < Date.parse(linkedAt) - 60_000) return null;
  const message = unwrap(raw.message);
  if (!message) return null;
  const text: string =
    message.conversation ??
    message.extendedTextMessage?.text ??
    message.imageMessage?.caption ??
    message.videoMessage?.caption ??
    message.documentMessage?.caption ??
    "";
  const media: InboundMedia[] = [];
  const files: { id: string; ref: WaMediaRef }[] = [];
  const file = (
    part: Record<string, any> | undefined,
    kind: InboundMedia["kind"],
    refKind: WaMediaRef["kind"],
    fallbackMime: string,
    name: string,
  ) => {
    if (!part?.mediaKey || (!part.directPath && !part.url)) return;
    const ref = `${id}:${media.length}`;
    media.push({ kind, ref, mime: String(part.mimetype || fallbackMime), name, size: sizeOf(part.fileLength) });
    files.push({
      id: ref,
      ref: {
        kind: refKind,
        directPath: part.directPath ?? null,
        url: part.url ?? null,
        mediaKey: base64(part.mediaKey),
      },
    });
  };
  file(message.imageMessage, "photo", "image", "image/jpeg", `photo-${id}.jpg`);
  file(message.videoMessage, "video", "video", "video/mp4", `video-${id}.mp4`);
  const audio = message.audioMessage;
  if (audio)
    file(
      audio,
      audio.ptt ? "voice" : "audio",
      "audio",
      audio.ptt ? "audio/ogg" : "audio/mpeg",
      audio.ptt ? "voice.ogg" : `audio-${id}`,
    );
  file(
    message.documentMessage,
    "document",
    "document",
    "application/octet-stream",
    String(message.documentMessage?.fileName || `file-${id}`),
  );
  if (!text.trim() && !media.length) return null;
  const context =
    message.extendedTextMessage?.contextInfo ??
    message.imageMessage?.contextInfo ??
    message.videoMessage?.contextInfo ??
    message.audioMessage?.contextInfo ??
    message.documentMessage?.contextInfo;
  const chatId = bareJid(me.id);
  return {
    message: {
      externalId: `m:${id}`,
      chatId,
      direct: true,
      sender: { id: chatId, name: raw.pushName || me.name || "" },
      sentAt: sentAt.toISOString(),
      text,
      ref: id,
      replyTo: typeof context?.stanzaId === "string" ? context.stanzaId : null,
      media,
    },
    files,
  };
}

const dayOf = (at: Date) => at.toISOString().slice(0, 10);

export function createWhatsAppAdapter({
  library,
  vault,
  events,
  counter,
  t,
  log = (line: string) => console.log(line),
  now = () => new Date(),
  minGapMs = 2_500,
  jitterMs = 2_000,
  dailyCap = DAILY_CAP,
  dailyWarn = DAILY_WARN,
  retryMs = 5_000,
  closeMs = 2_000,
}: {
  library: WhatsAppLibrary;
  vault: WaVault;
  events: {
    qr(code: string): void;
    linked(me: WaMe): void | Promise<void>;
    dropped(reason: WaDropReason): void;
  };
  /** How many messages went out today, kept by the caller (the hub's store) across restarts. */
  counter: { get(): string | null; set(value: string): void };
  t: (key: MessageKey, params?: Params) => string;
  log?: (line: string) => void;
  now?: () => Date;
  minGapMs?: number;
  jitterMs?: number;
  dailyCap?: number;
  dailyWarn?: number;
  retryMs?: number;
  /** How long a stop waits for the socket to hand over what it had read. */
  closeMs?: number;
}): ChannelAdapter & { me(): WaMe | null; logout(): Promise<void> } {
  let running = false;
  let socket: WaSocket | null = null;
  let me: WaMe | null = null;
  let open = false;
  let failures = 0;
  let restarts = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inbound: Promise<void> = Promise.resolve();
  let stopping: Promise<void> | null = null;
  /** Sockets done handing messages over: closed, and what they had read is passed on. */
  const finished = new WeakSet<WaSocket>();
  const closing = new Map<WaSocket, Promise<void>>();
  /** Kinbot's own messages, by id: what the phone may ask for again, and what must never come back as a request. */
  const sent = new Map<string, string>(vault.sent());
  const status: AdapterStatus = { state: "stopped", error: null, lastOkAt: null };

  function remember(id: string, text: string) {
    sent.set(id, text);
    if (sent.size > 300) sent.delete(sent.keys().next().value!);
    vault.saveSent(id, text);
  }

  /** Closes a socket once; its messages are still taken until what it had read is passed on. */
  function shut(opened: WaSocket) {
    let done = closing.get(opened);
    if (!done) {
      done = opened
        .close()
        .catch(() => {})
        .finally(() => {
          finished.add(opened);
          closing.delete(opened);
        });
      closing.set(opened, done);
    }
    return done;
  }

  function connect(receive: (message: InboundMessage) => Promise<void>) {
    if (!running) return;
    status.state = "connecting";
    const opened = library.open({
      session: vault.session(),
      saveSession: (session) => vault.saveSession(session),
      resend: (id) => sent.get(id) ?? null,
      log,
    });
    socket = opened;
    opened.onConnection((update) => {
      if (socket !== opened || !running) return;
      if (update.me?.id) me = update.me;
      if (update.qr) {
        status.state = "connecting";
        status.error = null;
        events.qr(update.qr);
      }
      if (update.connection === "open") {
        open = true;
        failures = 0;
        restarts = 0;
        status.state = "ok";
        status.error = null;
        status.lastOkAt = now().toISOString();
        if (me) void Promise.resolve(events.linked(me)).catch(() => {});
        return;
      }
      if (update.connection !== "close") return;
      open = false;
      socket = null;
      void shut(opened);
      const code = update.code ?? null;
      const linked = !!me;
      // WhatsApp asks for a new connection right after the QR is scanned: the same session, at once (a few times; more in
      // a row waits like any other drop, so a fault never loops).
      if (code === 515 && restarts < MAX_RESTARTS) {
        restarts++;
        return connect(receive);
      }
      // 500: the session's keys are broken; 411: the phone and this device disagree on the account. Neither mends itself.
      const badSession = code === 500 || code === 411;
      if (code === 401 || code === 403 || code === 440 || badSession || (!linked && (code === 408 || code === 428))) {
        const reason: WaDropReason = badSession
          ? "bad-session"
          : code === 401
            ? "logged-out"
            : code === 403
              ? "refused"
              : code === 440
                ? "replaced"
                : "expired";
        status.state = code === 440 ? "conflict" : reason === "expired" ? "stopped" : "refused";
        status.error = t(`channels.wa.dropped.${reason}` as MessageKey);
        log(`channels: whatsapp closed (${reason}); Kinbot stops trying until you connect again`);
        running = false;
        events.dropped(reason);
        return;
      }
      // Anything else passes (the network, WhatsApp restarting): try again, slower each time, never in a tight loop.
      failures++;
      status.state = "offline";
      status.error = t("channels.wa.offline");
      log(`channels: whatsapp offline (${code ?? "no code"}); trying again`);
      const wait = Math.min(300_000, retryMs * 2 ** Math.min(6, failures - 1));
      timer = setTimeout(() => connect(receive), wait);
      timer.unref?.();
    });
    opened.onMessages(({ messages }) => {
      // Not "is it the current socket": WhatsApp was told a message arrived before the library hands it over, so one that
      // comes while this socket closes (a stop, a drop) is kept all the same, or it is lost for good.
      if (finished.has(opened) || !me) return;
      for (const raw of messages) {
        const made = selfMessage(raw, me, { linkedAt: vault.linkedAt(), sent });
        if (!made) continue;
        for (const file of made.files) vault.saveMedia(file.id, file.ref);
        // One at a time, in order; the hub keeps each before the next.
        inbound = inbound
          .then(() => receive(made.message))
          .catch((error) => {
            log(`channels: whatsapp couldn't keep a message (${(error as Error).message})`);
          });
      }
    });
  }

  /** Today's count of messages sent, and whether the owner was told it nears the cap. */
  function today() {
    const day = dayOf(now());
    try {
      const saved = JSON.parse(counter.get() ?? "null") as { day?: string; count?: number; warned?: boolean } | null;
      if (saved?.day === day) return { day, count: Number(saved.count) || 0, warned: saved.warned === true };
    } catch {}
    return { day, count: 0, warned: false };
  }

  async function sendNow(jid: string, text: string) {
    const id = socket!.newId();
    remember(id, text);
    await socket!.sendText(jid, text, id);
    return id;
  }

  return {
    id: "whatsapp",
    limits: { maxText: MAX_TEXT, maxRendered: MAX_RENDERED, minGapMs, jitterMs, buttons: false },
    render: whatsappText,
    plain: (text) => text,
    bold: (text) => `*${text.replace(/\*/gu, "")}*`,
    me: () => me,
    /** Unlinks this device on the phone (Disconnect in Settings). */
    async logout() {
      await socket?.logout();
    },
    start(receive) {
      if (running) return;
      running = true;
      connect(receive);
    },
    /** Closes the link, then waits for what it had read to be kept (each step with a deadline: a stop never hangs). */
    stop() {
      stopping ??= (async () => {
        running = false;
        if (timer) clearTimeout(timer);
        timer = null;
        const last = socket;
        socket = null;
        open = false;
        if (last) void shut(last);
        await Promise.race([
          Promise.all(closing.values()),
          new Promise((resolve) => setTimeout(resolve, closeMs).unref?.()),
        ]);
        await inbound.catch(() => {});
        status.state = "stopped";
      })();
      return stopping;
    },
    async send(message) {
      const self = me ? bareJid(me.id) : null;
      // Kinbot writes only in the owner's own chat: never to another number, never to a group.
      if (!self || bareJid(message.chatId) !== self)
        throw new ChannelSendError("WhatsApp only answers in your own chat.", { permanent: true });
      if (!socket || !open) throw new ChannelSendError("WhatsApp isn't connected right now.", { retryAfterMs: 15_000 });
      const count = today();
      if (count.count >= dailyCap) {
        const tomorrow = new Date(`${count.day}T00:00:00.000Z`).getTime() + 86_400_000;
        throw new ChannelSendError("Today's WhatsApp messages are used up.", {
          retryAfterMs: Math.max(60_000, tomorrow - now().getTime() + Math.floor(Math.random() * 600_000)),
        });
      }
      let id: string;
      try {
        id = await sendNow(self, message.text);
      } catch (error) {
        throw new ChannelSendError(`WhatsApp didn't take the message (${(error as Error).message}).`);
      }
      count.count++;
      if (count.count >= dailyWarn && !count.warned) {
        count.warned = true;
        await sendNow(self, t("channels.wa.nearCap", { count: count.count, cap: dailyCap })).catch(() => {});
        count.count++;
      }
      counter.set(JSON.stringify(count));
      return { externalId: id };
    },
    async media(ref, maxBytes) {
      const found = vault.media(ref);
      if (!found) throw new ChannelMediaError("WhatsApp's copy of that file isn't known here any more.");
      return { bytes: await library.download(found, maxBytes), mime: "" };
    },
    status: () => ({ ...status }),
  };
}
