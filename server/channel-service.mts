// (#74) The Telegram channel as the gateway runs it: the saved setup (channel-config.mts), the adapter it makes from the
// token (channel-telegram.mts) and the hub it plugs into (channels.mts). Connect checks the token with Telegram before
// anything is saved, then hands back a one-time pairing link (`t.me/<bot>?start=<code>`). The CLI's requests
// (`kinbot channels telegram …`) are taken here too, from the keys' folder.
import type { MessageKey } from "../shared/i18n/index.mts";
import type { ChannelHub } from "./channels.mts";
import type { ChannelStore } from "./channel-store.mts";
import {
  TELEGRAM_TOKEN,
  answerRequest,
  takeRequest,
  type ChannelAnswer,
  type TelegramConfig,
  type TelegramView,
} from "./channel-config.mts";
import { TELEGRAM_API, TelegramError, createTelegramAdapter, createTelegramApi } from "./channel-telegram.mts";

export type TelegramStatus = TelegramView & {
  link: { state: string; error: string | null; lastOkAt: string | null };
  waiting: number;
  working: number;
  toSend: number;
  lastReceivedAt: string | null;
};

const refuse = (message: string, status = 400) => Object.assign(new Error(message), { status });
export const pairingLink = (username: string, code: string) => `https://t.me/${username}?start=${code}`;

export function createTelegramService({
  config,
  hub,
  store,
  keysDir,
  beforeWrite,
  apiBase = TELEGRAM_API,
  fetch: request = globalThis.fetch,
  t,
  log = (line: string) => console.log(line),
  pollSeconds,
  minGapMs,
  requestPollMs = 1_000,
}: {
  config: TelegramConfig;
  hub: ChannelHub;
  store: ChannelStore;
  /** Where the CLI leaves its requests; null: no CLI requests (a test, a secondary profile). */
  keysDir: string | null;
  beforeWrite?: () => void;
  apiBase?: string;
  fetch?: typeof globalThis.fetch;
  t: (key: MessageKey) => string;
  log?: (line: string) => void;
  pollSeconds?: number;
  minGapMs?: number;
  requestPollMs?: number;
}) {
  let attachedToken: string | null = null;
  let syncing: Promise<void> = Promise.resolve();
  let requestTimer: ReturnType<typeof setInterval> | null = null;
  let takingRequest = false;

  const offsetKey = "telegram:offset";
  const identity = {
    owner: () => config.owner(),
    pairingMatches: (code: string) => config.pairingMatches(code),
    bindOwner: (id: string, name: string) => config.bindOwner(id, name),
    needsYou: () => config.needsYou(),
    voice: () => config.voice(),
    answers: () => config.answers(),
  };

  /** Runs the adapter the saved token says: none, or one for that token. */
  function sync() {
    syncing = syncing.then(async () => {
      const token = await config.token();
      if (token === attachedToken) return;
      if (attachedToken) await hub.detach("telegram");
      attachedToken = null;
      if (!token) return;
      const adapter = createTelegramAdapter({
        api: createTelegramApi({ token, apiBase, fetch: request }),
        offset: {
          get: () => {
            const value = Number(store.meta(offsetKey));
            return Number.isSafeInteger(value) && value > 0 ? value : null;
          },
          set: (value) => store.setMeta(offsetKey, String(value)),
        },
        commands: [
          { command: "bots", description: t("channels.cmd.bots") },
          { command: "use", description: t("channels.cmd.use") },
          { command: "help", description: t("channels.cmd.help") },
        ],
        log,
        ...(pollSeconds !== undefined ? { pollSeconds } : {}),
        ...(minGapMs !== undefined ? { minGapMs } : {}),
      });
      hub.attach(adapter, identity);
      attachedToken = token;
    });
    return syncing;
  }

  /** Stops the running adapter, in turn with `sync`. */
  function detach() {
    syncing = syncing.then(async () => {
      if (attachedToken) await hub.detach("telegram");
      attachedToken = null;
    });
    return syncing;
  }

  async function view(): Promise<TelegramStatus> {
    const status = hub.status("telegram");
    const saved = await config.view();
    // Who answers is the owner's chat's bot now (`/use` in Telegram changes it too), else the one Settings chose.
    const answering = saved.owner ? await hub.ownerBot("telegram").catch(() => null) : null;
    return {
      ...saved,
      answers: answering?.slug ?? saved.answers,
      link: status.adapter,
      waiting: status.waiting,
      working: status.working,
      toSend: status.toSend,
      lastReceivedAt: status.lastReceivedAt,
    };
  }

  /** Checks the token with Telegram, saves it sealed and returns the pairing link. Nothing is saved on a failure. */
  async function connect(token: unknown) {
    const value = typeof token === "string" ? token.trim() : "";
    if (!TELEGRAM_TOKEN.test(value))
      throw refuse("That isn't a Telegram bot token. BotFather prints it as numbers, a colon, then letters.");
    let me;
    try {
      me = await createTelegramApi({ token: value, apiBase, fetch: request }).me();
    } catch (error) {
      const code = error instanceof TelegramError ? error.code : 0;
      if (code === 401 || code === 404) throw refuse("Telegram refused that token. Copy it again from BotFather.");
      throw refuse("Telegram couldn't be reached to check the token. Nothing was saved; try again.", 502);
    }
    const previous = config.bot();
    // Another bot: the old one's poll stops first, so it can't write its place back after the old chats are forgotten.
    if (previous && previous.id !== me.id) {
      await detach();
      store.forget("telegram");
    }
    const code = await config.connect(value, me);
    await sync();
    log(`channels: telegram connected as @${me.username}`);
    return { code, link: pairingLink(me.username, code), view: await view() };
  }

  async function pair() {
    const bot = config.bot();
    if (!bot) throw refuse("Connect a Telegram bot first.", 409);
    const code = await config.newPairing();
    return { code, link: pairingLink(bot.username, code), view: await view() };
  }

  async function disconnect() {
    await config.disconnect();
    await sync();
    store.forget("telegram");
    log("channels: telegram disconnected");
    return view();
  }

  async function setNeedsYou(on: unknown) {
    if (typeof on !== "boolean") throw refuse("needsYou must be true or false.");
    await config.setNeedsYou(on);
    return view();
  }

  async function setVoice(on: unknown) {
    if (typeof on !== "boolean") throw refuse("voice must be true or false.");
    await config.setVoice(on);
    return view();
  }

  /** The bot the owner's chat talks to from now on (null: the Main Bot); `/use` in the chat still changes it. */
  async function setAnswers(slug: unknown) {
    if (slug !== null && typeof slug !== "string") throw refuse("answers must be a bot or null.");
    const all = await hub.bots();
    const bot = slug === null ? (all.find((one) => one.primary) ?? null) : all.find((one) => one.slug === slug);
    if (slug !== null && !bot) throw refuse("No bot with that name can take messages.", 404);
    await config.setAnswers(slug);
    const owner = config.owner();
    if (owner && bot) store.setChatBot("telegram", owner.id, bot.slug);
    return view();
  }

  /** A hello in the owner's chat, so they see it works. */
  async function test() {
    if (!config.bot()) throw refuse("Connect a Telegram bot first.", 409);
    if (!(await hub.test("telegram"))) throw refuse("Pair your Telegram account first.", 409);
    return view();
  }

  /** What the CLI asked for, answered in its file. */
  async function takeCliRequest() {
    if (!keysDir || takingRequest) return;
    takingRequest = true;
    try {
      const asked = await takeRequest(keysDir);
      if (!asked) return;
      let answer: ChannelAnswer;
      try {
        if (asked.action === "connect") {
          const made = await connect(asked.token);
          answer = { id: asked.id, ok: true, message: "connected", link: made.link, code: made.code, view: made.view };
        } else if (asked.action === "pair") {
          const made = await pair();
          answer = { id: asked.id, ok: true, message: "paired", link: made.link, code: made.code, view: made.view };
        } else if (asked.action === "disconnect")
          answer = { id: asked.id, ok: true, message: "disconnected", view: await disconnect() };
        else if (asked.action === "needs-you")
          answer = { id: asked.id, ok: true, message: "saved", view: await setNeedsYou(asked.on) };
        else answer = { id: asked.id, ok: true, message: "status", view: await view() };
      } catch (error) {
        answer = { id: asked.id, ok: false, message: (error as Error).message };
      }
      await answerRequest(keysDir, answer, beforeWrite);
    } catch (error) {
      log(`channels: the CLI's request couldn't be answered (${(error as Error).message})`);
    } finally {
      takingRequest = false;
    }
  }

  return {
    view,
    connect,
    pair,
    disconnect,
    setNeedsYou,
    setVoice,
    setAnswers,
    test,
    sync,
    takeCliRequest,
    async start() {
      await sync();
      hub.start();
      if (keysDir && !requestTimer) {
        requestTimer = setInterval(() => void takeCliRequest(), requestPollMs);
        requestTimer.unref?.();
      }
    },
    async stop() {
      if (requestTimer) clearInterval(requestTimer);
      requestTimer = null;
      await hub.stop();
      attachedToken = null;
    },
  };
}

export type TelegramService = ReturnType<typeof createTelegramService>;
