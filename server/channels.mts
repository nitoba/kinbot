// (#74) The chat channel layer: Telegram now, WhatsApp next (docs/design/CHANNELS.md). One hub in the gateway takes what
// an adapter received, keeps it (channel-store.mts) before the adapter confirms it, hands the paired owner's messages to
// the right bot's main conversation, watches that turn and sends the reply back, cut and converted for the channel.
// Strangers are ignored and logged. Only an approval that just reads comes with buttons (`answersInChat`); anything else
// never completes in a chat app: the owner gets a one-time link to the conversation in Kinbot instead.
// The bridge runs here, in the gateway: a bot never sees the channel's token or this code's state.
import { createHash, randomBytes } from "node:crypto";
import { factsOf, fingerprint, isSafeCommand } from "../shared/approval-rules.mts";
import type { MessageKey, Params } from "../shared/i18n/index.mts";
import { notifyVerdict, quietUntil, type NotifyRules } from "../shared/notify-rules.mts";
import { continuedRun, T3_GOES_ON_MS } from "../shared/reserve.mts";
import { ROOM_RUN_OVER, chainReply, type ChainRun, type ChainTask, type ReplyItem } from "./room-lines.mts";
import { splitMarkdown, withoutUnshown, type Unshown } from "./channel-text.mts";
import type { ChannelId, ChannelStore, InboxRow } from "./channel-store.mts";
import { quiet } from "../shared/prompt-words.mts";

export type { ChannelId } from "./channel-store.mts";

// ── what an adapter gives and takes ───────────────────────────────────────────────────────────────────────────────

export type InboundMedia = {
  kind: "voice" | "audio" | "photo" | "document" | "video";
  /** The adapter's own handle for the file (Telegram's `file_id`; WhatsApp: a file it already saved). */
  ref: string;
  mime: string;
  name: string;
  size: number | null;
};

export type InboundMessage = {
  /** Unique within the channel, the same every time the channel hands the message over. */
  externalId: string;
  chatId: string;
  /** A one-to-one chat with a person. Groups and channels are ignored. */
  direct: boolean;
  sender: { id: string; name: string };
  sentAt: string;
  text: string;
  /** The channel's id of this message (what a reply to it names), and of the message this one replies to. */
  ref: string | null;
  replyTo: string | null;
  media: InboundMedia[];
  /** A button pressed: the token it carried and the channel's id for the press (to acknowledge it). */
  button?: { token: string; eventId: string; messageId: string | null };
};

export type OutboundButton = { label: string; token: string } | { label: string; url: string };
export type OutboundMessage = {
  chatId: string;
  /** Already in the channel's markup (`render`, `plain`). */
  text: string;
  buttons?: OutboundButton[][];
  replyTo?: string | null;
};
/** A message as the outbox keeps it: its Markdown (to cut it again) and the pieces that go after it, in order. */
type QueuedMessage = OutboundMessage & { source?: string; after?: QueuedMessage[] };

/**
 * What a send that failed says: wait and try again, or don't (a message the channel refuses as it is). `tooLong`: the
 * channel counts the text longer than it takes, so the hub cuts it again.
 */
export class ChannelSendError extends Error {
  retryAfterMs: number | null;
  permanent: boolean;
  tooLong: boolean;
  constructor(
    message: string,
    {
      retryAfterMs = null,
      permanent = false,
      tooLong = false,
    }: { retryAfterMs?: number | null; permanent?: boolean; tooLong?: boolean } = {},
  ) {
    super(message);
    this.retryAfterMs = retryAfterMs;
    this.permanent = permanent;
    this.tooLong = tooLong;
  }
}

/** A received file the channel won't hand over, now or later: too big, or refused for good. Said once, never retried. */
export class ChannelMediaError extends Error {
  tooBig: boolean;
  constructor(message: string, { tooBig = false }: { tooBig?: boolean } = {}) {
    super(message);
    this.tooBig = tooBig;
  }
}

/** A file that may come on a later try: the message waits, without the "T3 is away" note. */
class MediaWait extends Error {}

export type AdapterStatus = {
  state: "stopped" | "connecting" | "ok" | "offline" | "refused" | "conflict";
  /** Plain words for the owner; never the token. */
  error: string | null;
  lastOkAt: string | null;
};

export interface ChannelAdapter {
  readonly id: ChannelId;
  readonly limits: {
    /** The longest text one message takes, in the source Markdown's characters (with room for markup). */
    maxText: number;
    /** The longest text one message takes once in the channel's markup: a piece that grew past it is cut again. */
    maxRendered: number;
    /** The shortest time between two messages to one chat, and a random extra on top (a human-like pace). */
    minGapMs: number;
    jitterMs: number;
    /** Whether the channel draws buttons. Without, the hub lists the choices and takes "1", "2"… as the answer. */
    buttons: boolean;
  };
  /** Markdown in the channel's markup. */
  render(markdown: string): string;
  /** Plain words, made safe for the channel's markup. */
  plain(text: string): string;
  bold(text: string): string;
  /** Starts receiving. `receive` resolves once the message is kept; only then may the adapter confirm it to the channel. */
  start(receive: (message: InboundMessage) => Promise<void>): void;
  stop(): Promise<void>;
  send(message: OutboundMessage): Promise<{ externalId: string }>;
  /** Acknowledges a button press (the spinner on the button stops). */
  pressed?(eventId: string, text?: string): Promise<void>;
  /** Takes the buttons off a message that was answered. */
  clearButtons?(chatId: string, externalId: string): Promise<void>;
  typing?(chatId: string): Promise<void>;
  /** A received file's bytes, at most `maxBytes`. */
  media(ref: string, maxBytes: number): Promise<{ bytes: Buffer; mime: string }>;
  status(): AdapterStatus;
}

/** Who the owner is on a channel, and the pairing code that makes someone the owner. */
export type ChannelIdentity = {
  owner(): { id: string } | null;
  pairingMatches(code: string): boolean;
  bindOwner(id: string, name: string): Promise<void>;
  needsYou(): boolean;
  /** Whether voice notes are written down; off, the recording goes to the bot as a file. Absent: on. */
  voice?(): boolean;
  /** The bot a chat talks to until the owner picks another (a slug); absent or null: the Main Bot. */
  answers?(): string | null;
};

// ── what the gateway gives the hub ────────────────────────────────────────────────────────────────────────────────

export type ChannelBot = {
  slug: string;
  name: string;
  mainThreadId: string | null;
  primary: boolean;
};

export type ThreadProjection = {
  runs?: (ChainRun & { status: string; userMessageId?: string })[] | null;
  turnItems?: (ReplyItem & Record<string, unknown>)[] | null;
  subagents?: ChainTask[] | null;
} | null;

export type ChannelPorts = {
  /** The bots the owner can talk to (not hidden), with their main conversations. */
  bots(): Promise<ChannelBot[]>;
  /** Sends the owner's message to the bot's main conversation under `messageId` (a retry is the same command). */
  dispatch(
    bot: ChannelBot,
    message: { messageId: string; text: string; attachments: unknown[]; channel: ChannelId },
  ): Promise<void>;
  /** (section 54) Whether a message waits for a paused bot ("gone": the owner took it away), and "Atlas is paused until …". */
  waiting?(slug: string, messageId: string): Promise<{ standing: "kept" | "gone" | null; line: string }>;
  projection(bot: ChannelBot, threadId: string): Promise<ThreadProjection>;
  /** (#423) Whether an answer its AI plan stopped goes on by itself, now or when the plan is back. */
  goesOn?(threadId: string, runId: string): Promise<{ waiting: boolean; when: string | null } | null>;
  respond(bot: ChannelBot, threadId: string, requestId: string, decision: "accept" | "decline"): Promise<void>;
  /** A received file put where the bot's conversation can take it; returns the message's attachment. */
  upload(bot: ChannelBot, file: { name: string; mime: string; bytes: Buffer }): Promise<unknown>;
  /** A voice note's words, transcribed on this computer. */
  transcribe(audio: Buffer, mime: string): Promise<string>;
  /** Kinbot's address from outside (remote access), or null when it has none. */
  remoteBase(): Promise<string | null>;
  t(key: MessageKey, params?: Params): string;
  /** A secret a bot's words carry, masked as a push masks it (#180), before they leave for a chat app. */
  mask(text: string): string;
  /**
   * (#316) The owner's notification rules (#289) as they stand now, for what the hub sends on its own (a Needs you notice):
   * the quiet hours and choices, the time zone they are read in, and whether `bot` is muted. Absent: nothing is held.
   */
  notifyPolicy?(bot?: string | null): Promise<{ rules: NotifyRules; timeZone?: string; muted: boolean }>;
};

type ButtonAction =
  | { kind: "use"; slug: string }
  | {
      kind: "answer";
      slug: string;
      threadId: string;
      requestId: string;
      decision: "accept" | "decline";
      print: string;
      inboxId: number;
    };

/** Everything the hub says about a message is noted, so a restart doesn't say it twice. */
const note = (row: InboxRow, key: string) => row.notes.includes(key);

const WAITING_TYPES = new Set(["approval_request", "secret_request", "user_input_request"]);
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
/** How many tries a file that failed for a passing reason gets before it is skipped (and said). */
const MEDIA_ATTEMPTS = 4;
/** How old a message may be when it is handed over before the owner is told it waited (Kinbot was off). */
const LATE_MS = 5 * 60_000;
/** A message T3 couldn't take for this long gets a note that it is kept. */
const HELD_NOTE_ATTEMPTS = 3;
const GIVE_UP_MS = 24 * 3_600_000;
const SLOW_MS = 30 * 60_000;
const LINK_MS = 30 * 60_000;
/** How many held notices the summary lists before it says how many more wait. */
const SUMMARY_LINES = 5;
/** At most this many of the owner's messages a minute per chat; more wait their turn (never dropped). */
const INBOUND_PER_MINUTE = 30;

const backoff = (attempts: number) => Math.min(300_000, 5_000 * 2 ** Math.max(0, attempts - 1));

/** A UUID that is the same for the same channel message, so a retry is the same T3 command. */
export function messageIdFor(channel: ChannelId, externalId: string): string {
  const hex = createHash("sha256").update(`kinbot-channel:${channel}:${externalId}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 3) | 8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Words near a password, a key or a Vault value, read with `_`, `__` and `.` as spaces (`vault_get`, `.env`, `id_rsa`). */
const SECRETISH =
  /\b(password|passwd|senha|secret|segredo|token|api ?key|apikey|credentials?|netrc|credencia\w*|vault|cofre|2fa|otp|env|ssh|id rsa|id ed25519|private key|keychain|keyring)\b/iu;
const spaced = (text: string) => text.replace(/[_.]+/gu, " ");

/**
 * Whether an approval may be answered with a button in a chat app. An allowlist: only reading a file, or one plain command
 * that only reads (`isSafeCommand`: `ls`, `cat`, `git status`…), with nothing near a password or a Vault value. Everything
 * else (a file change, a permission, the network, a connected app or tool, an interpreter, a chained or unknown command, any
 * kind T3 adds later) goes to Kinbot through the one-time link.
 */
export function answersInChat(item: Record<string, unknown>): boolean {
  if (item.type !== "approval_request") return false;
  const facts = factsOf(item);
  if (!facts || facts.network || facts.permissions || facts.own || facts.app) return false;
  if (item.toolName !== undefined && item.toolName !== null) return false;
  const words = spaced(
    [item.title, item.prompt, item.reason].filter((value): value is string => typeof value === "string").join("\n"),
  );
  if (SECRETISH.test(words)) return false;
  if (facts.kind === "file-read") return true;
  return facts.kind === "command" && !!facts.command && isSafeCommand(facts.command);
}

const asText = (value: unknown) => (typeof value === "string" ? value : "");
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

const chatTarget = (slug: string, threadId: string) =>
  `/?bot=${encodeURIComponent(slug)}&thread=${encodeURIComponent(threadId)}`;

/** A bot by its slug or name, or the one name that starts with the words. */
const findBot = (all: ChannelBot[], words: string) => {
  const wanted = words.trim().replace(/^@/u, "").toLowerCase();
  if (!wanted) return null;
  const exact = all.find((bot) => bot.slug === wanted || bot.name.toLowerCase() === wanted);
  if (exact) return exact;
  const starts = all.filter((bot) => bot.name.toLowerCase().startsWith(wanted) || bot.slug.startsWith(wanted));
  return starts.length === 1 ? starts[0]! : null;
};

export function createChannelHub({
  store,
  ports,
  now = () => new Date(),
  log = (line: string) => console.log(line),
  tickMs = 500,
  watchMs = 2_000,
}: {
  store: ChannelStore;
  ports: ChannelPorts;
  now?: () => Date;
  log?: (line: string) => void;
  tickMs?: number;
  watchMs?: number;
}) {
  const adapters = new Map<ChannelId, { adapter: ChannelAdapter; identity: ChannelIdentity }>();
  const lastSent = new Map<string, number>();
  const lastTyping = new Map<string, number>();
  const lastWatch = new Map<number, number>();
  const inboundTimes = new Map<string, number[]>();
  const strangersLogged = new Map<string, number>();
  const noticed = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking: Promise<void> | null = null;
  let lastTidy = 0;
  const iso = () => now().toISOString();
  const t = ports.t;

  // ── receiving ──

  async function receive(channel: ChannelId, message: InboundMessage) {
    const kept = store.receive({
      channel,
      externalId: message.externalId,
      chatId: message.chatId,
      senderId: message.sender.id,
      sentAt: message.sentAt,
      data: JSON.stringify(message),
      now: iso(),
    });
    if (kept) store.setMeta(`${channel}:lastReceivedAt`, iso());
  }

  function attach(adapter: ChannelAdapter, identity: ChannelIdentity) {
    adapters.set(adapter.id, { adapter, identity });
    adapter.start((message) => receive(adapter.id, message));
  }
  async function detach(id: ChannelId) {
    const entry = adapters.get(id);
    adapters.delete(id);
    await entry?.adapter.stop();
  }

  // ── sending ──

  /** The shortest piece the hub cuts Markdown into when the channel still finds it too long. */
  const MIN_PIECE = 80;

  /**
   * Markdown cut to the channel's size, each piece in its markup. A piece whose markup grew past what the channel takes
   * (a table's padded columns, escaped characters) is cut again, smaller.
   */
  function pieces(adapter: ChannelAdapter, markdown: string, max: number): { source: string; text: string }[] {
    return splitMarkdown(markdown, max).flatMap((source) => {
      const text = adapter.render(source);
      if (text.length <= adapter.limits.maxRendered || max <= MIN_PIECE) return [{ source, text }];
      return pieces(adapter, source, Math.max(MIN_PIECE, Math.floor(max / 2)));
    });
  }

  /** The messages for some Markdown: the buttons on the last, the reply on the first. */
  function messagesFor(
    adapter: ChannelAdapter,
    chatId: string,
    markdown: string,
    max: number,
    { buttons, replyTo }: { buttons?: OutboundButton[][]; replyTo?: string | null } = {},
  ): QueuedMessage[] {
    const made = pieces(adapter, markdown, max);
    return made.map((piece, index) => ({
      chatId,
      text: piece.text,
      source: piece.source,
      ...(index === made.length - 1 && buttons ? { buttons } : {}),
      ...(index === 0 && replyTo ? { replyTo } : {}),
    }));
  }

  /** Queues text for a chat: Markdown cut to the channel's size, each piece in its markup. */
  function say(
    channel: ChannelId,
    chatId: string,
    markdown: string,
    {
      buttons,
      botSlug,
      replyTo,
    }: { buttons?: OutboundButton[][]; botSlug?: string | null; replyTo?: string | null } = {},
  ) {
    const entry = adapters.get(channel);
    if (!entry) return;
    for (const message of messagesFor(entry.adapter, chatId, markdown, entry.adapter.limits.maxText, {
      buttons,
      replyTo,
    }))
      store.queue({ channel, chatId, data: JSON.stringify(message), botSlug, now: iso() });
  }

  /** Buttons for a channel: its own, or numbered choices the owner answers with "1", "2"… */
  function buttonsFor(channel: ChannelId, chatId: string, choices: { label: string; action: ButtonAction }[][]) {
    const entry = adapters.get(channel)!;
    // One time for the whole list: a number picks from the newest list, which is the buttons made at that time.
    const at = iso();
    const rows = choices.map((row) =>
      row.map((choice) => {
        const token = randomBytes(12).toString("base64url");
        store.addButton(token, channel, chatId, JSON.stringify(choice.action), at);
        return { label: choice.label, token };
      }),
    );
    if (entry.adapter.limits.buttons) return { buttons: rows, suffix: "" };
    const flat = rows.flat();
    return {
      buttons: undefined,
      suffix: `\n\n${flat.map((button, index) => `*${index + 1}* · ${button.label}`).join("\n")}`,
    };
  }

  async function flushOutbox() {
    for (const row of store.dueOutbox(iso())) {
      const entry = adapters.get(row.channel);
      if (!entry) continue;
      const key = `${row.channel}:${row.chatId}`;
      const gap = entry.adapter.limits.minGapMs + Math.floor(Math.random() * (entry.adapter.limits.jitterMs + 1));
      if (now().getTime() - (lastSent.get(key) ?? 0) < gap) continue;
      const queued = JSON.parse(row.data) as QueuedMessage;
      const { source, after = [], ...message } = queued;
      lastSent.set(key, now().getTime());
      try {
        const sent = await entry.adapter.send(message);
        if (row.botSlug) store.sent(row.channel, row.chatId, sent.externalId, row.botSlug, iso());
        // The pieces a piece was cut into go one after another, in this same row, so nothing else comes between.
        if (after.length) store.rewriteOutbox(row.id, JSON.stringify({ ...after[0], after: after.slice(1) }), iso());
        else store.markOutbox(row.id, "sent", row.attempts + 1, iso());
      } catch (error) {
        const failure = error instanceof ChannelSendError ? error : null;
        const attempts = row.attempts + 1;
        // Longer than the channel counts it: cut again, smaller, rather than lost.
        if (failure?.tooLong && source && source.length > MIN_PIECE) {
          const again = messagesFor(entry.adapter, row.chatId, source, Math.max(40, Math.floor(source.length / 2)), {
            buttons: message.buttons,
            replyTo: message.replyTo,
          });
          const [first, ...rest] = again;
          if (first) {
            store.rewriteOutbox(row.id, JSON.stringify({ ...first, after: [...rest, ...after] }), iso());
            continue;
          }
        }
        const tooOld = now().getTime() - Date.parse(row.createdAt) > GIVE_UP_MS;
        if (failure?.permanent || tooOld) {
          store.markOutbox(row.id, "failed", attempts, iso());
          log(`channels: ${row.channel} refused a message (${failure?.message ?? (error as Error).message})`);
          continue;
        }
        const wait = failure?.retryAfterMs ?? backoff(attempts);
        store.markOutbox(row.id, "pending", attempts, new Date(now().getTime() + wait).toISOString());
      }
    }
  }

  // ── links back to Kinbot ──

  /** A one-time link to a bot's conversation in Kinbot, or null when Kinbot has no address from outside. */
  async function oneTimeLink(target: string): Promise<string | null> {
    const base = await ports.remoteBase().catch(() => null);
    if (!base) return null;
    const token = randomBytes(18).toString("base64url");
    store.addLink(token, target, iso(), new Date(now().getTime() + LINK_MS).toISOString());
    return `${base.replace(/\/+$/u, "")}/go/${token}`;
  }
  /** "Open it in Kinbot: <link>", or why there is no link. */
  async function openLine(slug: string, threadId: string) {
    const link = await oneTimeLink(chatTarget(slug, threadId));
    return link ? t("channels.openLink", { link }) : t("channels.openHere");
  }

  // ── the owner's messages ──

  async function bots() {
    return (await ports.bots()).filter((bot) => bot.mainThreadId);
  }
  /** The bot a message goes to: the one whose message it replies to, else the chat's, else the Main Bot. */
  async function botFor(channel: ChannelId, message: InboundMessage) {
    const all = await bots();
    const replied = message.replyTo ? store.sentBy(channel, message.chatId, message.replyTo) : null;
    const byReply = replied ? all.find((bot) => bot.slug === replied) : undefined;
    if (byReply) {
      store.setChatBot(channel, message.chatId, byReply.slug);
      return { bot: byReply, all };
    }
    return { bot: chatBotOf(channel, message.chatId, all), all };
  }
  /** The bot a chat talks to now: the one picked in it, else the one Settings chose, else the Main Bot. */
  function chatBotOf(channel: ChannelId, chatId: string, all: ChannelBot[]) {
    const chosen = store.chatBot(channel, chatId) ?? adapters.get(channel)?.identity.answers?.() ?? null;
    return (
      all.find((candidate) => candidate.slug === chosen) ?? all.find((candidate) => candidate.primary) ?? all[0] ?? null
    );
  }

  /** A short hello to the paired owner, from the bot that answers there (Settings' "Send a test"). */
  async function sayTest(channel: ChannelId): Promise<boolean> {
    const owner = adapters.get(channel)?.identity.owner();
    if (!owner) return false;
    // A private chat's id is the person's id on Telegram and WhatsApp alike.
    const bot = chatBotOf(channel, owner.id, await bots());
    say(channel, owner.id, t("channels.test", { bot: bot?.name ?? "Kinbot" }), bot ? { botSlug: bot.slug } : {});
    return true;
  }

  async function command(channel: ChannelId, row: InboxRow, message: InboundMessage): Promise<boolean> {
    const found = /^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/u.exec(message.text.trim());
    if (!found) return false;
    const name = found[1]!.toLowerCase();
    const rest = (found[2] ?? "").trim();
    const { bot, all } = await botFor(channel, message);
    if (name === "start" || name === "help") {
      say(channel, row.chatId, t(name === "start" ? "channels.hello" : "channels.help", { bot: bot?.name ?? "—" }));
      return true;
    }
    if (name === "bots") {
      if (!all.length) return (say(channel, row.chatId, t("channels.noBots")), true);
      const choices = all.map((candidate) => ({
        label: candidate.slug === bot?.slug ? `• ${candidate.name}` : candidate.name,
        action: { kind: "use" as const, slug: candidate.slug },
      }));
      const rows: (typeof choices)[] = [];
      for (let index = 0; index < choices.length; index += 2) rows.push(choices.slice(index, index + 2));
      const made = buttonsFor(channel, row.chatId, rows);
      say(channel, row.chatId, t("channels.botsList", { bot: bot?.name ?? "—" }) + made.suffix, {
        buttons: made.buttons,
      });
      return true;
    }
    if (name === "use") {
      const picked = findBot(all, rest);
      if (!picked) {
        say(channel, row.chatId, t(rest ? "channels.useUnknown" : "channels.useHow", { name: rest }));
        return true;
      }
      store.setChatBot(channel, row.chatId, picked.slug);
      say(channel, row.chatId, t("channels.using", { bot: picked.name }), { botSlug: picked.slug });
      return true;
    }
    return false;
  }

  /** Says something about a message once, even when the message is handled again (a retry, a restart). */
  function sayOnce(row: InboxRow, key: string, markdown: string, options: { replyTo?: string | null } = {}) {
    if (note(row, key)) return;
    row.notes.push(key);
    store.markInbox(row.id, { notes: row.notes });
    say(row.channel, row.chatId, markdown, options);
  }

  /**
   * The owner's message, with a voice note's words and the files put where the bot can take them. A file that can't come
   * (too big, or refused for good) is said once and skipped, so the rest of the message and the chat after it go on; one
   * that may come later is tried again a few times, then skipped the same way.
   */
  async function prepare(channel: ChannelId, row: InboxRow, message: InboundMessage, bot: ChannelBot) {
    const entry = adapters.get(channel)!;
    const parts = message.text.trim() ? [message.text.trim()] : [];
    const attachments: unknown[] = [];
    for (const media of message.media) {
      const key = `media:${media.ref}`;
      if (media.size !== null && media.size > MAX_MEDIA_BYTES) {
        sayOnce(row, key, t("channels.fileTooBig", { name: media.name }));
        continue;
      }
      let file: { bytes: Buffer; mime: string };
      try {
        file = await entry.adapter.media(media.ref, MAX_MEDIA_BYTES);
      } catch (error) {
        const refused = error instanceof ChannelMediaError;
        if (!refused && row.attempts + 1 < MEDIA_ATTEMPTS) throw new MediaWait((error as Error).message);
        log(`channels: ${channel} couldn't hand over a file (${(error as Error).message})`);
        sayOnce(
          row,
          key,
          t(refused && error.tooBig ? "channels.fileTooBig" : "channels.fileFailed", {
            name: media.name,
          }),
        );
        continue;
      }
      const listen = entry.identity.voice?.() !== false;
      if (!listen && (media.kind === "voice" || media.kind === "audio"))
        sayOnce(row, `${key}:kept`, t("channels.voiceOff", { bot: bot.name }));
      if (listen && (media.kind === "voice" || media.kind === "audio")) {
        let words: string;
        try {
          words = (
            await ports.transcribe(
              file.bytes,
              // Telegram serves downloads as application/octet-stream: the message's own type wins.
              media.mime || (media.kind === "voice" ? "audio/ogg" : file.mime),
            )
          ).trim();
        } catch (error) {
          sayOnce(row, key, t("channels.voiceFailed", { reason: (error as Error).message }));
          continue;
        }
        if (!words) {
          sayOnce(row, key, t("channels.voiceEmpty"));
          continue;
        }
        sayOnce(row, key, t("channels.voiceHeard", { words }), { replyTo: message.ref });
        parts.push(words);
        continue;
      }
      attachments.push(
        await ports.upload(bot, {
          name: quiet(media.name), // T3 writes it in the bot's prompt, and others may have named the file
          mime: file.mime || media.mime,
          bytes: file.bytes,
        }),
      );
    }
    // As typed: only the paired owner is served here, and their `@file`, `/command` and `$skill` work as at the computer. Kinbot can't
    // tell a message they forwarded from one they wrote, so an `@path` in a forwarded one is opened too: a risk the owner accepted.
    return { text: parts.join("\n\n"), attachments };
  }

  function rateLimited(key: string) {
    const minuteAgo = now().getTime() - 60_000;
    const times = (inboundTimes.get(key) ?? []).filter((time) => time > minuteAgo);
    inboundTimes.set(key, times);
    if (times.length >= INBOUND_PER_MINUTE) return true;
    times.push(now().getTime());
    return false;
  }

  async function processInbox(row: InboxRow) {
    const entry = adapters.get(row.channel);
    if (!entry) return;
    const { identity } = entry;
    const message = JSON.parse(row.data) as InboundMessage & {
      prepared?: { text: string; attachments: unknown[] };
    };
    const done = (state: InboxRow["state"] = "done") => store.markInbox(row.id, { state });
    // What Kinbot doesn't take keeps no words: only who and when stay, until the week's tidy.
    const ignore = () => store.markInbox(row.id, { state: "ignored", data: "{}" });
    if (!message.direct) return ignore();
    const owner = identity.owner();
    if (!owner || owner.id !== message.sender.id) {
      const code = /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{6,64})$/u.exec(message.text.trim())?.[1];
      if (code && identity.pairingMatches(code)) {
        await identity.bindOwner(message.sender.id, message.sender.name);
        log(`channels: ${row.channel} paired with its owner`);
        const { bot } = await botFor(row.channel, message);
        say(row.channel, row.chatId, t("channels.paired", { bot: bot?.name ?? "—" }));
        return done();
      }
      // Only who and when, never what a stranger wrote; once an hour per stranger.
      const last = strangersLogged.get(message.sender.id) ?? 0;
      if (now().getTime() - last > 3_600_000) {
        strangersLogged.delete(message.sender.id);
        strangersLogged.set(message.sender.id, now().getTime());
        if (strangersLogged.size > 500) strangersLogged.delete(strangersLogged.keys().next().value!);
        log(
          `channels: ${row.channel} ignored a message from someone who isn't the owner (account ${message.sender.id})`,
        );
      }
      return ignore();
    }
    if (rateLimited(`${row.channel}:${row.chatId}`)) {
      store.markInbox(row.id, { nextAt: new Date(now().getTime() + 15_000).toISOString() });
      return;
    }
    if (message.button) return pressed(row, message);
    // A channel without buttons: a bare number picks from the newest /bots list, and only from it. An approval is never
    // answered by a number (one typed for something else would answer it): on such a channel it goes to Kinbot.
    if (!entry.adapter.limits.buttons && /^\d{1,2}$/u.test(message.text.trim())) {
      const choice = store.lastButtons(row.channel, row.chatId)[Number(message.text.trim()) - 1];
      const kind = choice ? (JSON.parse(choice.data) as ButtonAction).kind : null;
      if (choice && kind === "use")
        return pressed(row, {
          ...message,
          button: { token: choice.token, eventId: "", messageId: null },
        });
    }
    if (await command(row.channel, row, message)) return done();
    const { bot } = await botFor(row.channel, message);
    if (!bot?.mainThreadId) {
      say(row.channel, row.chatId, t("channels.noBots"));
      return done();
    }
    try {
      const prepared = message.prepared ?? (await prepare(row.channel, row, message, bot));
      if (!prepared.text && !prepared.attachments.length) return done();
      const messageId = messageIdFor(row.channel, row.externalId);
      // Prepared before means it may have reached T3 already: a stop between the hand-over and this row's mark. T3 is
      // asked first, and a refused hand-over is checked the same way, so nothing rests on how T3 takes a repeated command.
      const already = !!message.prepared && (await handedOver(bot, messageId));
      if (!message.prepared) store.markInbox(row.id, { data: JSON.stringify({ ...message, prepared }) });
      if (!already)
        try {
          await ports.dispatch(bot, {
            messageId,
            text: prepared.text,
            attachments: prepared.attachments,
            channel: row.channel,
          });
        } catch (error) {
          if (!(await handedOver(bot, messageId))) throw error;
        }
      store.markInbox(row.id, {
        state: "dispatched",
        botSlug: bot.slug,
        threadId: bot.mainThreadId,
        messageId,
        dispatchedAt: iso(),
      });
      store.setChatBot(row.channel, row.chatId, bot.slug);
      const waits = await ports.waiting?.(bot.slug, messageId).catch(() => null);
      if (waits?.standing === "kept") {
        if (!waits.line) return void typing(row.channel, row.chatId); // the bot is back: it goes after those before it
        say(row.channel, row.chatId, t("channels.paused", { line: waits.line }), { botSlug: bot.slug });
        return;
      }
      if (now().getTime() - Date.parse(row.sentAt) > LATE_MS)
        say(row.channel, row.chatId, t("channels.late", { bot: bot.name, at: row.sentAt.slice(11, 16) }), {
          botSlug: bot.slug,
        });
      void typing(row.channel, row.chatId);
    } catch (error) {
      const attempts = row.attempts + 1;
      log(`channels: ${row.channel} couldn't hand a message to ${bot.slug} yet (${(error as Error).message})`);
      if (now().getTime() - Date.parse(row.receivedAt) > GIVE_UP_MS) {
        say(row.channel, row.chatId, t("channels.gaveUp", { bot: bot.name }));
        return done("failed");
      }
      const notes = row.notes.slice();
      if (!(error instanceof MediaWait) && attempts >= HELD_NOTE_ATTEMPTS && !note(row, "held")) {
        notes.push("held");
        say(row.channel, row.chatId, t("channels.held", { bot: bot.name }));
      }
      store.markInbox(row.id, {
        attempts,
        nextAt: new Date(now().getTime() + backoff(attempts)).toISOString(),
        notes,
      });
    }
  }

  /** Whether the bot's conversation already has the message (a run for it, queued or not, or the message itself). */
  async function handedOver(bot: ChannelBot, messageId: string) {
    const projection = (await ports.projection(bot, bot.mainThreadId!).catch(() => null)) as
      (ThreadProjection & { messages?: { id?: unknown }[] | null }) | null;
    return (
      (projection?.runs ?? []).some((run) => run.userMessageId === messageId) ||
      (projection?.messages ?? []).some((entry) => entry?.id === messageId)
    );
  }

  async function typing(channel: ChannelId, chatId: string) {
    const key = `${channel}:${chatId}`;
    if (now().getTime() - (lastTyping.get(key) ?? 0) < 5_000) return;
    lastTyping.set(key, now().getTime());
    await adapters
      .get(channel)
      ?.adapter.typing?.(chatId)
      .catch(() => {});
  }

  // ── buttons ──

  async function pressed(row: InboxRow, message: InboundMessage) {
    const entry = adapters.get(row.channel)!;
    const press = message.button!;
    const raw = store.useButton(press.token, row.channel, row.chatId, iso());
    const acknowledge = (text?: string) =>
      press.eventId ? entry.adapter.pressed?.(press.eventId, text).catch(() => {}) : undefined;
    const clear = () =>
      press.messageId ? entry.adapter.clearButtons?.(row.chatId, press.messageId).catch(() => {}) : undefined;
    store.markInbox(row.id, { state: "done" });
    if (!raw) {
      await acknowledge(t("channels.buttonUsed"));
      return;
    }
    const action = JSON.parse(raw) as ButtonAction;
    const all = await bots();
    const bot = all.find((candidate) => candidate.slug === action.slug);
    if (!bot) {
      await acknowledge(t("channels.noBots"));
      return;
    }
    if (action.kind === "use") {
      store.setChatBot(row.channel, row.chatId, bot.slug);
      await acknowledge(bot.name);
      say(row.channel, row.chatId, t("channels.using", { bot: bot.name }), { botSlug: bot.slug });
      return;
    }
    // An answer is sent only for the request that was shown: read again, still waiting, the same action.
    const projection = await ports.projection(bot, action.threadId).catch(() => null);
    const item = (projection?.turnItems ?? []).find(
      (candidate) => candidate.type === "approval_request" && candidate.requestId === action.requestId,
    );
    if (!item || item.status !== "waiting" || fingerprint(factsOf(item)) !== action.print) {
      await acknowledge(t("channels.answerGone"));
      await clear();
      say(row.channel, row.chatId, `${t("channels.answerGone")} ${await openLine(bot.slug, action.threadId)}`);
      return;
    }
    try {
      await ports.respond(bot, action.threadId, action.requestId, action.decision);
    } catch (error) {
      log(`channels: ${row.channel} couldn't answer a request (${(error as Error).message})`);
      await acknowledge(t("channels.answerFailed"));
      say(row.channel, row.chatId, `${t("channels.answerFailed")} ${await openLine(bot.slug, action.threadId)}`);
      return;
    }
    const said = t(action.decision === "accept" ? "channels.approved" : "channels.declined", {
      bot: bot.name,
    });
    await acknowledge(said);
    await clear();
    say(row.channel, row.chatId, said, { botSlug: bot.slug });
  }

  // ── watching what the bot does with a message ──

  async function announce(row: InboxRow, bot: ChannelBot, item: Record<string, unknown>) {
    const channel = row.channel;
    const entry = adapters.get(channel);
    if (!entry) return;
    const type = String(item.type);
    const kind = String(item.requestKind ?? "");
    const what =
      type === "secret_request"
        ? t("channels.wantsSecret", { bot: bot.name })
        : type === "user_input_request"
          ? t("channels.wantsAnswer", { bot: bot.name })
          : t("channels.wantsApproval", {
              bot: bot.name,
              what: t(
                (["command", "file-change", "file-read", "permission", "mcp-elicitation"].includes(kind)
                  ? `push.waiting.${kind}`
                  : "push.waiting.other") as MessageKey,
              ),
            });
    const title = ports.mask(asText(item.title) || asText(item.label));
    const prompt = ports.mask(asText(item.prompt));
    const reason = ports.mask(asText(item.reason));
    const question =
      type === "user_input_request" && Array.isArray(item.questions)
        ? ports.mask(
            (item.questions as { question?: unknown }[])
              .map((asked) => asText(asked.question))
              .filter(Boolean)
              .join("\n"),
          )
        : "";
    const body = [
      `**${what}**`,
      title ? clip(title, 300) : "",
      prompt && prompt !== title ? "```\n" + clip(prompt, 1_500) + "\n```" : "",
      reason ? `_${clip(reason, 500)}_` : "",
      question ? clip(question, 800) : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    if (!entry.adapter.limits.buttons || !answersInChat(item)) {
      const why =
        type === "secret_request"
          ? "channels.inKinbotSecret"
          : type === "user_input_request"
            ? "channels.inKinbotQuestion"
            : "channels.inKinbotSensitive";
      say(channel, row.chatId, `${body}\n\n${t(why)} ${await openLine(bot.slug, row.threadId!)}`, {
        botSlug: bot.slug,
      });
      return;
    }
    const action = {
      slug: bot.slug,
      threadId: row.threadId!,
      requestId: String(item.requestId),
      print: fingerprint(factsOf(item)),
      inboxId: row.id,
      kind: "answer" as const,
    };
    const made = buttonsFor(channel, row.chatId, [
      [
        { label: t("channels.approve"), action: { ...action, decision: "accept" } },
        { label: t("channels.notNow"), action: { ...action, decision: "decline" } },
      ],
    ]);
    say(channel, row.chatId, body + made.suffix, { buttons: made.buttons, botSlug: bot.slug });
  }

  const UNSHOWN_KEYS: Record<Unshown, MessageKey> = {
    diagram: "channels.unshown.diagram",
    chart: "channels.unshown.chart",
    table: "channels.unshown.table",
    image: "channels.unshown.image",
    card: "channels.unshown.card",
  };

  async function deliverReply(row: InboxRow, bot: ChannelBot, text: string, cards: boolean, many: boolean) {
    const words = Object.fromEntries(Object.entries(UNSHOWN_KEYS).map(([kind, key]) => [kind, t(key)])) as Record<
      Unshown,
      string
    >;
    const cleaned = withoutUnshown(ports.mask(text), words);
    const lines = [cleaned.text.trim()];
    if (cards || cleaned.unshown.some((kind) => kind !== "image")) {
      lines.push(`_${t("channels.moreInKinbot", { bot: bot.name })}_ ${await openLine(bot.slug, row.threadId!)}`);
    }
    const reply = lines.filter(Boolean).join("\n\n");
    say(row.channel, row.chatId, many ? `**${bot.name}**\n${reply}` : reply, { botSlug: bot.slug });
  }

  async function watch(row: InboxRow) {
    if (!adapters.has(row.channel) || !row.threadId || !row.messageId) return;
    if (now().getTime() - (lastWatch.get(row.id) ?? 0) < watchMs) return;
    lastWatch.set(row.id, now().getTime());
    const all = await bots();
    const bot = all.find((candidate) => candidate.slug === row.botSlug);
    if (!bot) return store.markInbox(row.id, { state: "done" });
    const waits = await ports.waiting?.(bot.slug, row.messageId).catch(() => undefined);
    if (waits === undefined && ports.waiting) return; // whether it still waits can't be told now
    // It waits for a paused bot: its time counts from when it goes out.
    if (waits?.standing === "kept") return store.markInbox(row.id, { dispatchedAt: iso() });
    const projection = await ports.projection(bot, row.threadId).catch(() => null);
    if (!projection) return;
    const runs = projection.runs ?? [];
    const items = projection.turnItems ?? [];
    const first = runs.find((candidate) => candidate.userMessageId === row.messageId) ?? null;
    const last = first && continuedRun(runs, first.id); // (#423) an answer its AI plan stopped goes on in another run
    const run = first && (runs.find((candidate) => candidate.id === last) ?? first);
    // T3 was started again, and goes on by itself with what it cut a moment later.
    if (run?.status === "cancelled" && now().getTime() - Date.parse(run.completedAt ?? "") < T3_GOES_ON_MS) return;
    const goesOn = run?.status === "failed" ? await ports.goesOn?.(row.threadId, run.id) : null;
    if (goesOn) {
      if (goesOn.waiting && !row.notes.includes("plan-wait")) {
        store.markInbox(row.id, { notes: [...row.notes, "plan-wait"] });
        say(
          row.channel,
          row.chatId,
          goesOn.when
            ? t("channels.planWaitUntil", { bot: bot.name, time: goesOn.when })
            : t("channels.planWait", { bot: bot.name }),
          { botSlug: bot.slug },
        );
      }
      return;
    }
    const age = now().getTime() - Date.parse(row.dispatchedAt ?? row.receivedAt);
    // Taken away by the owner while it waited. (One that went out is "gone" too, and T3 has its run by then.)
    if (!run && waits?.standing === "gone" && age > 60_000) return store.markInbox(row.id, { state: "done" });
    const notes = row.notes.slice();
    const resolved =
      run && ROOM_RUN_OVER.has(run.status)
        ? chainReply(items, runs, run.id, now().getTime(), projection.subagents ?? [])
        : null;
    const runIds = new Set(resolved?.chain.runIds ?? (run ? [run.id] : []));
    for (const item of items) {
      if (!WAITING_TYPES.has(String(item.type)) || item.status !== "waiting" || !runIds.has(String(item.runId)))
        continue;
      const key = `request:${String(item.requestId ?? item.id)}`;
      if (notes.includes(key)) continue;
      notes.push(key);
      store.markInbox(row.id, { notes });
      await announce(row, bot, item);
    }
    if (resolved && (resolved.chain.settled || resolved.chain.stalled)) {
      const status = resolved.answerStatus ?? run!.status;
      const cards = items.some(
        (item) =>
          runIds.has(String(item.runId)) &&
          item.type === "dynamic_tool" &&
          /(^|__|\.)ui_show$/u.test(String((item as Record<string, unknown>).toolName ?? "")),
      );
      if (resolved.reply?.text.trim()) await deliverReply(row, bot, resolved.reply.text, cards, all.length > 1);
      else if (status === "failed" || status === "interrupted" || status === "cancelled")
        say(
          row.channel,
          row.chatId,
          `${t("channels.runFailed", { bot: bot.name })} ${await openLine(bot.slug, row.threadId)}`,
          {
            botSlug: bot.slug,
          },
        );
      else if (cards) await deliverReply(row, bot, "", true, all.length > 1);
      else
        say(row.channel, row.chatId, t("channels.noReply", { bot: bot.name }), {
          botSlug: bot.slug,
        });
      lastWatch.delete(row.id);
      return store.markInbox(row.id, { state: "done", notes });
    }
    if (age > GIVE_UP_MS) {
      say(
        row.channel,
        row.chatId,
        `${t("channels.tooLong", { bot: bot.name })} ${await openLine(bot.slug, row.threadId)}`,
      );
      lastWatch.delete(row.id);
      return store.markInbox(row.id, { state: "done", notes });
    }
    if (age > SLOW_MS && !notes.includes("slow")) {
      notes.push("slow");
      store.markInbox(row.id, { notes });
      say(row.channel, row.chatId, t("channels.slow", { bot: bot.name }), { botSlug: bot.slug });
    }
    const waiting = runs.some((candidate) => candidate.status === "waiting" && runIds.has(candidate.id));
    if (!waiting && age < SLOW_MS) void typing(row.channel, row.chatId);
  }

  // ── Needs you ──

  /**
   * A push that says a bot waits for the owner, sent to the channels where the owner turned Needs you on. A conversation
   * the hub already watches for the owner's message is left out: its request comes with its buttons, as part of the turn
   * the owner started. (#316) The owner's notification rules (#289) apply here as they do to the push: a muted bot's notice
   * goes nowhere, and in the quiet hours the notice is held (in the database, so a restart keeps it) and goes out in one
   * summary when they end, unless it expires before then and the owner lets those through. Nothing leaves Needs you: that
   * list is read from the conversations.
   */
  async function needsYou(push: {
    title: string;
    body: string;
    tag: string;
    url: string;
    bot?: string;
    thread?: string;
    kind?: string;
    expiresAt?: number;
  }) {
    // The request was answered: what was held for it is stale.
    if (push.kind === "resolved") return store.unhold(push.tag);
    if (push.kind !== "waiting") return;
    const at = now().getTime();
    if (at - (noticed.get(push.tag) ?? 0) < 10 * 60_000) return;
    const policy = await ports.notifyPolicy?.(push.bot ?? null).catch(() => null);
    if (policy?.muted) return;
    const held =
      !!policy &&
      notifyVerdict({ topic: "request", expiresAt: push.expiresAt ?? null }, policy.rules, at, policy.timeZone) ===
        "drop";
    const watched = store.dispatched();
    for (const [channel, { identity }] of adapters) {
      const owner = identity.owner();
      if (!owner || !identity.needsYou()) continue;
      if (watched.some((row) => row.channel === channel && row.botSlug === push.bot)) continue;
      noticed.set(push.tag, at);
      if (held) {
        store.hold({
          channel,
          tag: push.tag,
          botSlug: push.bot ?? null,
          title: ports.mask(push.title),
          body: ports.mask(push.body),
          url: push.url,
          expiresAt: push.expiresAt ?? null,
          now: iso(),
        });
        continue;
      }
      const link = await linkTo(push.url, at);
      // A private chat's id is the person's id on Telegram and WhatsApp alike.
      say(
        channel,
        owner.id,
        `**${ports.mask(push.title)}**\n${ports.mask(push.body)}\n\n${link ? t("channels.openLink", { link }) : t("channels.openHere")}`,
        push.bot ? { botSlug: push.bot } : {},
      );
    }
    if (noticed.size > 500) noticed.delete(noticed.keys().next().value!);
  }

  /** A one-time link to a page of Kinbot (30 minutes), or null when Kinbot has no address from outside. */
  async function linkTo(url: string, at: number): Promise<string | null> {
    const base = await ports.remoteBase().catch(() => null);
    if (!base || !url.startsWith("/")) return null;
    const token = randomBytes(18).toString("base64url");
    store.addLink(token, url, new Date(at).toISOString(), new Date(at + LINK_MS).toISOString());
    return `${base.replace(/\/+$/u, "")}/go/${token}`;
  }

  /**
   * (#316) What the quiet hours held goes out, once they are over (or the owner turned them off): one short summary per
   * channel, with a link to Needs you. A notice whose bot was muted meanwhile, whose request has expired, or whose channel
   * no longer sends Needs you is dropped; when the rules can't be read the notices stay held.
   */
  async function releaseHeld() {
    const rows = store.held();
    if (!rows.length) return;
    const at = now().getTime();
    const policy = await ports.notifyPolicy?.().catch(() => null);
    if (ports.notifyPolicy && !policy) return;
    if (policy && quietUntil(policy.rules, at, policy.timeZone) !== null) return;
    const muted = new Map<string, boolean>();
    const channels = new Set(rows.map((row) => row.channel));
    for (const channel of channels) {
      const entry = adapters.get(channel);
      if (!entry) continue; // not connected right now: held until it is
      const mine = rows.filter((row) => row.channel === channel);
      const owner = entry.identity.owner();
      const keep: typeof mine = [];
      for (const row of mine) {
        if (row.botSlug && !muted.has(row.botSlug))
          muted.set(row.botSlug, (await ports.notifyPolicy?.(row.botSlug).catch(() => null))?.muted === true);
        const silenced = row.botSlug ? muted.get(row.botSlug) === true : false;
        const expired = row.expiresAt !== null && row.expiresAt <= at;
        if (owner && entry.identity.needsYou() && !silenced && !expired) keep.push(row);
      }
      if (keep.length && owner) {
        const shown = keep.slice(0, SUMMARY_LINES).map((row) => {
          const line = `${ports.mask(row.title)}: ${ports.mask(row.body)}`;
          return `• ${clip(line.replace(/\s+/gu, " "), 110)}`;
        });
        if (keep.length > shown.length) shown.push(t("channels.quiet.more", { count: keep.length - shown.length }));
        const link = await linkTo(keep.length === 1 ? keep[0]!.url : "/", at);
        const only = keep.length === 1 ? keep[0]!.botSlug : null;
        say(
          channel,
          owner.id,
          `**${t("channels.quiet.title", { count: keep.length })}**\n${shown.join("\n")}\n\n${link ? t("channels.openLink", { link }) : t("channels.openHere")}`,
          only ? { botSlug: only } : {},
        );
      }
      for (const row of mine) store.unhold(row.tag, channel);
    }
  }

  // ── the loop ──

  async function tickOnce() {
    for (const row of store.dueInbox(iso())) {
      try {
        await processInbox(row);
      } catch (error) {
        log(`channels: a message couldn't be handled (${(error as Error).message})`);
        store.markInbox(row.id, {
          attempts: row.attempts + 1,
          nextAt: new Date(now().getTime() + backoff(row.attempts + 1)).toISOString(),
        });
      }
    }
    for (const row of store.dispatched()) {
      try {
        await watch(row);
      } catch (error) {
        log(`channels: couldn't read a bot's turn (${(error as Error).message})`);
      }
    }
    await releaseHeld().catch((error) => log(`channels: couldn't release held notices (${(error as Error).message})`));
    await flushOutbox();
    if (now().getTime() - lastTidy > 3_600_000) {
      lastTidy = now().getTime();
      store.tidy(now());
    }
  }

  /** One pass: what is due in, what the bots answered, what is due out. Passes never overlap. */
  function tick(): Promise<void> {
    if (ticking) return ticking;
    ticking = tickOnce().finally(() => (ticking = null));
    return ticking;
  }

  return {
    attach,
    detach,
    adapter: (id: ChannelId) => adapters.get(id)?.adapter ?? null,
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => void tick(), tickMs);
      timer.unref?.();
    },
    /** Stops the loop and waits for a pass in flight (a hand-over to T3 is marked before the database may close). */
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      await ticking?.catch(() => {});
      for (const id of Array.from(adapters.keys())) await detach(id);
    },
    needsYou,
    test: sayTest,
    /** The bots a chat can talk to (they have a main conversation). */
    bots,
    /** The bot the owner's chat on a channel talks to now. */
    async ownerBot(id: ChannelId) {
      const owner = adapters.get(id)?.identity.owner();
      return owner ? chatBotOf(id, owner.id, await bots()) : null;
    },
    /** Whether the owner's chat on a channel can be with this bot: it is now, or `/use` or a reply there would make it so. */
    async reaches(id: ChannelId, slug: string) {
      return Boolean(adapters.get(id)?.identity.owner()) && (await bots()).some((bot) => bot.slug === slug);
    },
    /** Where a one-time link goes, once (the `/go/<token>` route). */
    useLink: (token: string) => store.useLink(token, iso()),
    status(id: ChannelId) {
      return {
        adapter: adapters.get(id)?.adapter.status() ?? {
          state: "stopped" as const,
          error: null,
          lastOkAt: null,
        },
        ...store.counts(id),
        lastReceivedAt: store.meta(`${id}:lastReceivedAt`),
      };
    },
  };
}

export type ChannelHub = ReturnType<typeof createChannelHub>;

/**
 * (#74) Stops each channel at once, each under its own deadline: a slow one (WhatsApp writing its session down) never
 * eats the time another needs to mark a hand-over in flight before the database closes.
 */
export function stopEach(stops: (() => Promise<unknown>)[], deadlineMs: number) {
  return Promise.all(
    stops.map((stop) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        Promise.resolve()
          .then(stop)
          .catch(() => {}),
        new Promise((resolve) => (timer = setTimeout(resolve, deadlineMs))),
      ]).finally(() => clearTimeout(timer));
    }),
  );
}
