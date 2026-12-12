// (#74) Telegram, through its official Bot API with long polling: Kinbot asks Telegram for new messages (`getUpdates`),
// so it needs no public address and no webhook. Telegram keeps a message for a day until Kinbot confirms it with the
// next `offset`, and the hub keeps it before that (channels.mts), so a message sent while Kinbot was off arrives when it
// is back. The token is in every request's path; it never reaches a log or an error a page shows (`hideToken`).
import type { AdapterStatus, ChannelAdapter, InboundMedia, InboundMessage, OutboundMessage } from "./channels.mts";
import { ChannelMediaError, ChannelSendError } from "./channels.mts";
import { escapeHtml, telegramHtml } from "./channel-text.mts";
import type { TelegramBotInfo } from "./channel-config.mts";

export const TELEGRAM_API = "https://api.telegram.org";
/** Telegram's limit is 4096 characters of text; the Markdown is cut a little shorter so its markup usually fits. */
const MAX_TEXT = 3_500;
/** Telegram counts the text once its markup is read; the markup's own length is never less, so it is a safe measure. */
const MAX_RENDERED = 4_096;
const POLL_SECONDS = 25;

type TgUser = { id: number; is_bot?: boolean; first_name?: string; last_name?: string; username?: string };
type TgFile = { file_id: string; file_size?: number; mime_type?: string; file_name?: string; duration?: number };
type TgMessage = {
  message_id: number;
  date: number;
  chat: { id: number; type: string };
  from?: TgUser;
  text?: string;
  caption?: string;
  reply_to_message?: { message_id: number };
  voice?: TgFile;
  audio?: TgFile;
  photo?: (TgFile & { width: number; height: number })[];
  document?: TgFile;
  video?: TgFile;
};
type TgUpdate = {
  update_id: number;
  message?: TgMessage;
  callback_query?: { id: string; from: TgUser; data?: string; message?: TgMessage };
};

const nameOf = (user: TgUser | undefined) =>
  [user?.first_name, user?.last_name].filter(Boolean).join(" ") || (user?.username ? `@${user.username}` : "");

/** The update as the hub reads it; null for what Kinbot doesn't take (an edit, a bot, a channel post). */
export function inboundOf(update: TgUpdate): InboundMessage | null {
  const press = update.callback_query;
  if (press) {
    if (!press.message || !press.data || press.from.is_bot) return null;
    return {
      externalId: `c:${press.id}`,
      chatId: String(press.message.chat.id),
      direct: press.message.chat.type === "private",
      sender: { id: String(press.from.id), name: nameOf(press.from) },
      sentAt: new Date().toISOString(),
      text: "",
      ref: null,
      replyTo: null,
      media: [],
      button: { token: press.data, eventId: press.id, messageId: String(press.message.message_id) },
    };
  }
  const message = update.message;
  if (!message || !message.from || message.from.is_bot) return null;
  const media: InboundMedia[] = [];
  if (message.voice)
    media.push({
      kind: "voice",
      ref: message.voice.file_id,
      mime: message.voice.mime_type ?? "audio/ogg",
      name: "voice.ogg",
      size: message.voice.file_size ?? null,
    });
  if (message.audio)
    media.push({
      kind: "audio",
      ref: message.audio.file_id,
      mime: message.audio.mime_type ?? "audio/mpeg",
      name: message.audio.file_name ?? "audio",
      size: message.audio.file_size ?? null,
    });
  if (message.photo?.length) {
    // The largest size Telegram made of the picture.
    const photo = message.photo.at(-1)!;
    media.push({
      kind: "photo",
      ref: photo.file_id,
      mime: "image/jpeg",
      name: `photo-${message.message_id}.jpg`,
      size: photo.file_size ?? null,
    });
  }
  if (message.document)
    media.push({
      kind: "document",
      ref: message.document.file_id,
      mime: message.document.mime_type ?? "application/octet-stream",
      name: message.document.file_name ?? `file-${message.message_id}`,
      size: message.document.file_size ?? null,
    });
  if (message.video)
    media.push({
      kind: "video",
      ref: message.video.file_id,
      mime: message.video.mime_type ?? "video/mp4",
      name: message.video.file_name ?? `video-${message.message_id}.mp4`,
      size: message.video.file_size ?? null,
    });
  return {
    externalId: `m:${message.chat.id}:${message.message_id}`,
    chatId: String(message.chat.id),
    direct: message.chat.type === "private",
    sender: { id: String(message.from.id), name: nameOf(message.from) },
    sentAt: new Date(message.date * 1000).toISOString(),
    text: message.text || message.caption || "",
    ref: String(message.message_id),
    replyTo: message.reply_to_message ? String(message.reply_to_message.message_id) : null,
    media,
  };
}

/** A Telegram API error, in words that never carry the token. */
export class TelegramError extends Error {
  code: number;
  retryAfter: number | null;
  constructor(code: number, message: string, retryAfter: number | null = null) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** One Bot API client. `apiBase` is Telegram's own address; tests give a fake server's. */
export function createTelegramApi({
  token,
  apiBase = TELEGRAM_API,
  fetch: request = globalThis.fetch,
}: {
  token: string;
  apiBase?: string;
  fetch?: typeof globalThis.fetch;
}) {
  const hideToken = (text: string) => text.split(token).join("<token>");
  async function call<T>(
    method: string,
    body: Record<string, unknown> = {},
    timeoutMs = 15_000,
    signal?: AbortSignal,
  ): Promise<T> {
    let res: Response;
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      res = await request(`${apiBase}/bot${token}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        redirect: "error",
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch (error) {
      throw new TelegramError(0, hideToken(`Couldn't reach Telegram (${(error as Error).name}).`));
    }
    const answer = (await res.json().catch(() => null)) as {
      ok?: boolean;
      result?: T;
      description?: string;
      error_code?: number;
      parameters?: { retry_after?: number };
    } | null;
    if (!answer?.ok)
      throw new TelegramError(
        answer?.error_code ?? res.status,
        hideToken(String(answer?.description ?? `Telegram answered ${res.status}`)).slice(0, 300),
        answer?.parameters?.retry_after ?? null,
      );
    return answer.result as T;
  }
  return {
    call,
    hideToken,
    async me(): Promise<TelegramBotInfo> {
      const me = await call<{ id: number; username?: string; first_name?: string }>("getMe");
      if (!me.username) throw new TelegramError(400, "Telegram didn't say the bot's username.");
      return { id: String(me.id), username: me.username, name: me.first_name ?? me.username };
    },
    /**
     * A received file's bytes. What won't come now or later is a `ChannelMediaError`: Telegram's 400 for a file over its
     * 20 MB limit ("file is too big"), or any other 400 for the file; the hub says it once and goes on. A network error, a
     * 429 or a "temporarily unavailable" may pass, and is a `TelegramError` the hub tries again.
     */
    async download(fileId: string, maxBytes: number): Promise<{ bytes: Buffer; mime: string }> {
      let file: { file_path?: string; file_size?: number };
      try {
        file = await call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId });
      } catch (error) {
        const failure = error as TelegramError;
        if (failure.code === 400 && !/temporarily/iu.test(failure.message))
          throw new ChannelMediaError(failure.message, { tooBig: /too big/iu.test(failure.message) });
        throw failure;
      }
      if (!file.file_path) throw new ChannelMediaError("Telegram has no copy of that file.");
      if ((file.file_size ?? 0) > maxBytes)
        throw new ChannelMediaError("That file is too big to pass on.", { tooBig: true });
      let res: Response;
      try {
        res = await request(`${apiBase}/file/bot${token}/${file.file_path}`, {
          redirect: "error",
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        throw new TelegramError(0, hideToken(`Couldn't fetch the file from Telegram (${(error as Error).name}).`));
      }
      if (!res.ok) throw new TelegramError(res.status, `Telegram answered ${res.status} for the file.`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > maxBytes) throw new ChannelMediaError("That file is too big to pass on.", { tooBig: true });
      return { bytes, mime: res.headers.get("content-type") ?? "" };
    },
  };
}

export type TelegramApi = ReturnType<typeof createTelegramApi>;

/** The words of what the bot's menu offers, in the owner's language. */
export type TelegramCommands = { command: string; description: string }[];

/** Buttons as Telegram's inline keyboard: a token comes back as the press's `data`, a link opens. */
const markup = (buttons: OutboundMessage["buttons"]) =>
  buttons?.length
    ? {
        inline_keyboard: buttons.map((row) =>
          row.map((button) =>
            "url" in button
              ? { text: button.label, url: button.url }
              : { text: button.label, callback_data: button.token },
          ),
        ),
      }
    : undefined;

export function createTelegramAdapter({
  api,
  offset,
  commands,
  log = (line: string) => console.log(line),
  pollSeconds = POLL_SECONDS,
  retryMs = 5_000,
  minGapMs = 1_000,
}: {
  api: TelegramApi;
  /** Where the last confirmed update is kept (the hub's store), so a restart doesn't ask for old ones again. */
  offset: { get(): number | null; set(value: number): void };
  commands?: TelegramCommands;
  log?: (line: string) => void;
  pollSeconds?: number;
  retryMs?: number;
  /** Telegram takes about one message a second in a chat. */
  minGapMs?: number;
}): ChannelAdapter {
  let running = false;
  let loop: Promise<void> | null = null;
  let abort: AbortController | null = null;
  const status: AdapterStatus = { state: "stopped", error: null, lastOkAt: null };
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      abort?.signal.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
    });

  async function poll(receive: (message: InboundMessage) => Promise<void>) {
    if (commands?.length) await api.call("setMyCommands", { commands }).catch(() => {});
    // oxlint-disable-next-line no-unmodified-loop-condition -- stop() clears it, from outside the loop
    while (running) {
      try {
        const next = offset.get();
        const updates = await api.call<TgUpdate[]>(
          "getUpdates",
          {
            timeout: pollSeconds,
            allowed_updates: ["message", "callback_query"],
            ...(next !== null ? { offset: next } : {}),
          },
          (pollSeconds + 10) * 1000,
          abort?.signal,
        );
        status.state = "ok";
        status.error = null;
        status.lastOkAt = new Date().toISOString();
        for (const update of updates) {
          if (!running) return;
          const message = inboundOf(update);
          // Kept first; only then is it confirmed (the offset of the next call).
          if (message) await receive(message);
          offset.set(update.update_id + 1);
        }
      } catch (error) {
        if (!running) return;
        const failure = error instanceof TelegramError ? error : new TelegramError(0, String(error));
        if (failure.code === 401 || failure.code === 404) {
          status.state = "refused";
          status.error = "Telegram refused the bot's token. Connect the bot again with a new token from BotFather.";
          await sleep(60_000);
        } else if (failure.code === 409) {
          status.state = "conflict";
          status.error =
            "Another program reads this bot's messages (a webhook, or another copy of Kinbot). Use a bot only Kinbot uses.";
          await sleep(30_000);
        } else if (failure.code === 429) {
          await sleep((failure.retryAfter ?? 5) * 1000);
        } else {
          status.state = "offline";
          status.error = failure.code ? failure.message : "Telegram can't be reached right now. Kinbot keeps trying.";
          await sleep(retryMs);
        }
        log(`channels: telegram ${failure.code || "offline"}: ${failure.message}`);
      }
    }
  }

  return {
    id: "telegram",
    limits: { maxText: MAX_TEXT, maxRendered: MAX_RENDERED, minGapMs, jitterMs: 0, buttons: true },
    render: telegramHtml,
    plain: escapeHtml,
    bold: (text) => `<b>${escapeHtml(text)}</b>`,
    start(receive) {
      if (running) return;
      running = true;
      abort = new AbortController();
      status.state = "connecting";
      loop = poll(receive).finally(() => {
        status.state = "stopped";
      });
    },
    async stop() {
      running = false;
      // The long poll in flight is cut, so a new connection with the same token isn't refused as a second reader.
      abort?.abort();
      await loop?.catch(() => {});
    },
    async send(message) {
      const body = {
        chat_id: message.chatId,
        text: message.text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        ...(message.replyTo
          ? { reply_parameters: { message_id: Number(message.replyTo), allow_sending_without_reply: true } }
          : {}),
        ...(message.buttons?.length ? { reply_markup: markup(message.buttons) } : {}),
      };
      try {
        const sent = await api.call<{ message_id: number }>("sendMessage", body);
        return { externalId: String(sent.message_id) };
      } catch (error) {
        const failure = error instanceof TelegramError ? error : new TelegramError(0, String(error));
        // Telegram's own words for a text over its limit (400): the hub cuts it again.
        if (failure.code === 400 && /(message|text) is too long/iu.test(failure.message))
          throw new ChannelSendError(failure.message, { permanent: true, tooLong: true });
        // Markup Telegram can't read: the same words once more as plain text, rather than nothing.
        if (failure.code === 400 && /parse entities|can't parse/iu.test(failure.message)) {
          const plain = message.text
            .replace(/<[^>]+>/gu, "")
            .replace(/&lt;/gu, "<")
            .replace(/&gt;/gu, ">")
            .replace(/&amp;/gu, "&");
          const { parse_mode: _mode, ...rest } = body;
          const sent = await api
            .call<{ message_id: number }>("sendMessage", { ...rest, text: plain })
            .catch((again) => {
              throw new ChannelSendError((again as Error).message, { permanent: true });
            });
          return { externalId: String(sent.message_id) };
        }
        if (failure.code === 429)
          throw new ChannelSendError(failure.message, { retryAfterMs: (failure.retryAfter ?? 5) * 1000 });
        // The owner blocked the bot, or a chat that isn't there: trying again won't help.
        throw new ChannelSendError(failure.message, { permanent: failure.code === 400 || failure.code === 403 });
      }
    },
    async pressed(eventId, text) {
      await api.call("answerCallbackQuery", {
        callback_query_id: eventId,
        ...(text ? { text: text.slice(0, 190) } : {}),
      });
    },
    async clearButtons(chatId, externalId) {
      await api.call("editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: Number(externalId),
        reply_markup: { inline_keyboard: [] },
      });
    },
    async typing(chatId) {
      await api.call("sendChatAction", { chat_id: chatId, action: "typing" });
    },
    media: (ref, maxBytes) => api.download(ref, maxBytes),
    status: () => ({ ...status }),
  };
}
