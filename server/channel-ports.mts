// (#74) What the chat channels' hub (channels.mts) needs from the gateway, made from the gateway's own pieces: the bots, the
// T3 pool that reaches each bot's machine, the access reconciler (a message goes with its bot's level acknowledged, as a
// room member's does), the masker (what a bot wrote leaves masked, as a push does) and remote access (the links back).
// A voice note is written down by the T3 Code on this computer only, so the audio never leaves it.
import type { MessageKey, Params } from "../shared/i18n/index.mts";
import { audioFormat, decodeAudio, speechLanguage, transcribeWithT3 } from "./channel-voice.mts";
import { isBotPaused } from "./bot-pause-gate.mts";
import type { ChannelBot, ChannelPorts } from "./channels.mts";

type Target = { baseUrl: string; token: string };
type GatewayBot = {
  slug: string;
  name: string;
  mainThreadId?: string | null;
  primary?: boolean;
  hidden?: boolean;
  adopted?: unknown;
};

export function createChannelPorts({
  listBots,
  environmentOf,
  pool,
  target,
  withAccess,
  remoteBase,
  mask,
  notifyPolicy,
  pause,
  goesOn,
  locale,
  t,
  ffmpeg = "ffmpeg",
  fetch: request = globalThis.fetch,
}: {
  listBots: () => Promise<GatewayBot[]>;
  /** The machine a bot's conversation is on (null: this one). */
  environmentOf: (threadId: string) => Promise<string | null>;
  pool: {
    call: <T = unknown>(environmentId: string | null, tag: string, payload: object) => Promise<T>;
    dispatch: (environmentId: string | null, command: object) => Promise<unknown>;
  };
  /** (section 54) Keeps a message for a bot that is paused; null when it isn't, and the message goes out. */
  pause?: {
    keep: (
      slug: string,
      channel: string,
      environmentId: string | null,
      command: Record<string, unknown>,
    ) => Promise<void>;
    waiting: NonNullable<ChannelPorts["waiting"]>;
  };
  /** A machine's T3 address and token (null: this computer's). */
  target: (environmentId: string | null) => Promise<Target>;
  /** Sends inside the bot's access queue, its level acknowledged first; refuses when it can't be. */
  withAccess: (slug: string, threadId: string, send: (mode: unknown) => Promise<unknown>) => Promise<unknown>;
  remoteBase: () => Promise<string | null>;
  mask: (text: string) => string;
  /** (#316) The owner's notification rules, as `ChannelPorts.notifyPolicy` says. */
  notifyPolicy?: ChannelPorts["notifyPolicy"];
  /** (#423) As `ChannelPorts.goesOn` says. */
  goesOn?: ChannelPorts["goesOn"];
  locale: () => string;
  t: (key: MessageKey, params?: Params) => string;
  ffmpeg?: string;
  fetch?: typeof globalThis.fetch;
}): ChannelPorts {
  const where = (bot: ChannelBot) => environmentOf(bot.mainThreadId ?? "");
  return {
    async bots() {
      return (await listBots())
        .filter((bot) => !bot.hidden && bot.mainThreadId)
        .map((bot) => ({
          slug: bot.slug,
          name: bot.name,
          mainThreadId: bot.mainThreadId ?? null,
          primary: bot.primary === true,
        }));
    },
    async dispatch(bot, message) {
      const threadId = bot.mainThreadId;
      if (!threadId) throw new Error("the bot has no conversation");
      const env = await where(bot);
      const command = {
        // The same id each time: a retry after a lost answer is the same command, not a second message.
        commandId: message.messageId,
        type: "message.dispatch",
        threadId,
        messageId: message.messageId,
        text: message.text,
        attachments: message.attachments,
        // The owner's own message, as the app sends it (rooms' "agent"/"server" would make it a bot's).
        createdBy: "user",
        creationSource: "web",
        deliveryIntent: "auto",
        explicitQueue: true,
        dispatchMode: { type: "queue_after_active" },
      };
      try {
        await withAccess(bot.slug, threadId, () => pool.dispatch(env, command));
      } catch (error) {
        if (!pause || !isBotPaused(error)) throw error;
        await pause.keep(bot.slug, message.channel, env, command);
      }
    },
    async projection(bot, threadId) {
      return pool.call(await where(bot), "orchestration.getThreadProjection", { threadId });
    },
    async respond(bot, threadId, requestId, decision) {
      await pool.dispatch(await where(bot), { type: "runtime-request.respond", threadId, requestId, decision });
    },
    async upload(bot, file) {
      const env = await where(bot);
      const type = file.mime.startsWith("image/") ? "image" : "file";
      const mimeType = file.mime || "application/octet-stream";
      const made = await pool.call<{ attachmentId: string; relativeUrl: string }>(env, "attachments.createUploadUrl", {
        type,
        name: file.name,
        mimeType,
        sizeBytes: file.bytes.length,
      });
      if (!made?.attachmentId || typeof made.relativeUrl !== "string" || !made.relativeUrl.startsWith("/"))
        throw new Error("T3 Code didn't give a place for the file.");
      const machine = await target(env);
      const res = await request(machine.baseUrl + made.relativeUrl, {
        method: "POST",
        headers: { authorization: `Bearer ${machine.token}`, "content-type": mimeType },
        body: new Uint8Array(file.bytes),
        redirect: "error",
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`T3 Code answered ${res.status} for the file.`);
      return { type, id: made.attachmentId, name: file.name, mimeType, sizeBytes: file.bytes.length };
    },
    async transcribe(audio, mime) {
      const format = audioFormat(mime);
      if (!format) throw new Error(t("channels.voiceUnreadable"));
      let pcm: Buffer;
      try {
        pcm = await decodeAudio(ffmpeg, audio, format);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          throw new Error(t("channels.voiceNoFfmpeg"), { cause: error });
        throw new Error(t("channels.voiceUnreadable"), { cause: error });
      }
      const hints = (await listBots().catch(() => [])).map((bot) => bot.name).slice(0, 8);
      return transcribeWithT3(await target(null), pcm, speechLanguage(locale()), { t, fetch: request, hints });
    },
    remoteBase,
    t,
    mask,
    ...(notifyPolicy ? { notifyPolicy } : {}),
    ...(pause ? { waiting: pause.waiting } : {}),
    ...(goesOn ? { goesOn } : {}),
  };
}
