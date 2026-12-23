// (#74) A chat channel's setup: `telegram.json` in the keys' folder, which the isolation wrapper hides whole, so no bot
// can read the token or make itself the owner. The bot's token is sealed with the Vault's key (like `voice-service.json`;
// the key replacement re-seals it, `at: "sealed"`); beside the seal sit only what the owner is shown: the Telegram bot's
// name, who is paired as the owner, the pairing code's hash and when it ends, and whether Needs you items go there.
//
// The CLI doesn't seal: it has no business holding the vault key. `kinbot channels telegram …` leaves a request in
// `telegram-request.json` (0600, same folder) and the gateway answers in `telegram-answer.json`.
import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs, rmSync } from "node:fs";
import path from "node:path";
import { readPrivate } from "./executor-saved.mts";
import { safeEqual } from "./safe-equal.mts";
import { replaceFile } from "./safe-write.mts";
import { decrypt, encrypt, loadOrCreateKey, type VaultEnvelope } from "./vault.mts";
import { hashToken } from "./channel-store.mts";

/** How long a pairing code works. */
export const PAIRING_MS = 15 * 60_000;
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** A token as BotFather prints it: the bot's number, a colon, then the secret. */
export const TELEGRAM_TOKEN = /^\d{5,16}:[A-Za-z0-9_-]{30,64}$/u;

export type ChannelOwner = { id: string; name: string; pairedAt: string };
export type TelegramBotInfo = { id: string; username: string; name: string };

type Stored = {
  version: 1;
  bot: TelegramBotInfo | null;
  owner: ChannelOwner | null;
  pairing: { codeHash: string; expiresAt: string } | null;
  needsYou: boolean;
  /** Voice notes are written down on this computer and the bot gets the words; off, the owner is told to write. */
  voice: boolean;
  /** The bot a new chat talks to (a slug); null: the Main Bot. */
  answers: string | null;
  connectedAt: string | null;
  sealed: VaultEnvelope | null;
};
const EMPTY: Stored = {
  version: 1,
  bot: null,
  owner: null,
  pairing: null,
  needsYou: false,
  voice: true,
  answers: null,
  connectedAt: null,
  sealed: null,
};

/** What a page or the CLI is shown: never the token. */
export type TelegramView = {
  connected: boolean;
  bot: TelegramBotInfo | null;
  owner: { name: string; pairedAt: string } | null;
  pairing: { expiresAt: string } | null;
  needsYou: boolean;
  voice: boolean;
  /** The bot the owner's chat talks to now (a slug); null: the Main Bot. */
  answers: string | null;
  connectedAt: string | null;
  /** The seal is there but won't open (Kinbot moved to another computer without its vault key). */
  unreadable?: true;
};

export const newPairingCode = () =>
  Array.from(randomBytes(10), (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join("");

const str = (value: unknown) => (typeof value === "string" ? value : null);

export function createTelegramConfig({
  file,
  keyFile,
  beforeWrite,
  now = () => new Date(),
  warn = console.warn,
}: {
  file: string;
  keyFile: string;
  beforeWrite?: () => void;
  now?: () => Date;
  warn?: (message: string) => void;
}) {
  let cache: Stored | undefined;
  let token: { value: string | null } | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T,>(task: () => Promise<T>) => {
    const next = queue.then(task, task);
    queue = next.catch(() => {});
    return next;
  };

  function read(): Stored {
    if (cache) return cache;
    try {
      const body = readPrivate(file);
      if (body === null) return (cache = structuredClone(EMPTY));
      const raw = JSON.parse(body) as Partial<Stored>;
      const bot =
        raw.bot && str(raw.bot.id) && str(raw.bot.username)
          ? { id: raw.bot.id, username: raw.bot.username, name: str(raw.bot.name) ?? raw.bot.username }
          : null;
      const owner =
        raw.owner && str(raw.owner.id) && str(raw.owner.pairedAt)
          ? { id: raw.owner.id, name: str(raw.owner.name) ?? "", pairedAt: raw.owner.pairedAt }
          : null;
      const pairing =
        raw.pairing && str(raw.pairing.codeHash) && str(raw.pairing.expiresAt)
          ? { codeHash: raw.pairing.codeHash, expiresAt: raw.pairing.expiresAt }
          : null;
      cache = {
        version: 1,
        bot,
        owner,
        pairing,
        needsYou: raw.needsYou === true,
        voice: raw.voice !== false,
        answers: str(raw.answers),
        connectedAt: str(raw.connectedAt),
        sealed: raw.sealed ?? null,
      };
    } catch {
      warn("Telegram: the saved setup couldn't be read, so it is ignored.");
      cache = structuredClone(EMPTY);
    }
    return cache;
  }

  async function write(next: Stored) {
    beforeWrite?.();
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n", 0o600);
    cache = next;
  }

  /** The token, opened from its seal; null when there is none or the seal won't open. */
  async function tokenNow(): Promise<string | null> {
    if (token) return token.value;
    const stored = read();
    let value: string | null = null;
    if (stored.sealed) {
      try {
        const opened = decrypt(await loadOrCreateKey(keyFile, { create: false }), stored.sealed) as unknown as {
          token?: unknown;
        };
        value = typeof opened.token === "string" && TELEGRAM_TOKEN.test(opened.token) ? opened.token : null;
      } catch {
        value = null;
      }
    }
    // One saved or removed while the key was read is the token now; what this read found is the old one (#387).
    token ??= { value };
    return token.value;
  }

  const view = async (): Promise<TelegramView> => {
    const stored = read();
    const open = stored.sealed ? await tokenNow() : null;
    const live = (stored.pairing?.expiresAt ?? "") > now().toISOString() ? stored.pairing : null;
    return {
      connected: !!open,
      bot: stored.bot,
      owner: stored.owner ? { name: stored.owner.name, pairedAt: stored.owner.pairedAt } : null,
      pairing: live ? { expiresAt: live.expiresAt } : null,
      needsYou: stored.needsYou,
      voice: stored.voice,
      answers: stored.answers,
      connectedAt: stored.connectedAt,
      ...(stored.sealed && !open ? { unreadable: true as const } : {}),
    };
  };

  return {
    view,
    /** The token, for the gateway's adapter only. */
    token: () => queue.then(tokenNow, tokenNow),
    owner: (): ChannelOwner | null => read().owner,
    needsYou: () => read().needsYou,
    voice: () => read().voice,
    answers: () => read().answers,
    bot: () => read().bot,
    /** Saves a checked token and the bot it belongs to. A new bot forgets the old owner; the same bot keeps it. */
    connect: (value: string, bot: TelegramBotInfo) =>
      serial(async () => {
        if (!TELEGRAM_TOKEN.test(value))
          throw Object.assign(new Error("That isn't a Telegram bot token."), { status: 400 });
        const stored = read();
        const sameBot = stored.bot?.id === bot.id;
        const code = newPairingCode();
        await write({
          ...stored,
          bot,
          owner: sameBot ? stored.owner : null,
          pairing: { codeHash: hashToken(code), expiresAt: new Date(now().getTime() + PAIRING_MS).toISOString() },
          connectedAt: now().toISOString(),
          sealed: encrypt(await loadOrCreateKey(keyFile), { token: value }),
        });
        token = { value };
        return code;
      }),
    /** A new pairing code; the old one stops working. The owner already paired stays until another one pairs. */
    newPairing: () =>
      serial(async () => {
        const stored = read();
        if (!stored.sealed) throw Object.assign(new Error("Connect a Telegram bot first."), { status: 409 });
        const code = newPairingCode();
        await write({
          ...stored,
          pairing: { codeHash: hashToken(code), expiresAt: new Date(now().getTime() + PAIRING_MS).toISOString() },
        });
        return code;
      }),
    /** Whether `code` is the pairing code now. */
    pairingMatches(code: string): boolean {
      const pairing = read().pairing;
      if (!pairing || pairing.expiresAt <= now().toISOString()) return false;
      return safeEqual(hashToken(code.trim().toLowerCase()), pairing.codeHash);
    },
    /** Makes this account the owner and spends the code. */
    bindOwner: (id: string, name: string) =>
      serial(async () => {
        const stored = read();
        await write({ ...stored, owner: { id, name, pairedAt: now().toISOString() }, pairing: null });
      }),
    setNeedsYou: (on: boolean) =>
      serial(async () => {
        const stored = read();
        await write({ ...stored, needsYou: on });
      }),
    setVoice: (on: boolean) =>
      serial(async () => {
        const stored = read();
        await write({ ...stored, voice: on });
      }),
    setAnswers: (slug: string | null) =>
      serial(async () => {
        const stored = read();
        await write({ ...stored, answers: slug });
      }),
    disconnect: () =>
      serial(async () => {
        beforeWrite?.();
        await fs.rm(file, { force: true });
        cache = structuredClone(EMPTY);
        token = { value: null };
      }),
    /** As the voice service's: the key replacement runs `work` between writes, then the cached file is read again. */
    exclusive<T>(work: () => Promise<T>): Promise<T> {
      return serial(async () => {
        try {
          return await work();
        } finally {
          cache = undefined;
          token = undefined;
        }
      });
    },
    /** Forgets what was read: the file may have changed under it (a key replacement, a restore). */
    reload() {
      cache = undefined;
      token = undefined;
    },
  };
}

export type TelegramConfig = ReturnType<typeof createTelegramConfig>;

// ── the CLI's requests ─────────────────────────────────────────────────────────────────────────────────────────────

export type ChannelRequest =
  | { id: string; action: "connect"; token: string }
  | { id: string; action: "pair" }
  | { id: string; action: "disconnect" }
  | { id: string; action: "needs-you"; on: boolean }
  | { id: string; action: "status" };
export type ChannelAnswer = {
  id: string;
  ok: boolean;
  message: string;
  link?: string;
  code?: string;
  view?: TelegramView;
};

/** A request as the CLI makes it: the gateway's answer names its id. */
export type ChannelAsk = ChannelRequest extends infer R ? (R extends unknown ? Omit<R, "id"> : never) : never;

export const requestFile = (keysDir: string) => path.join(keysDir, "telegram-request.json");
export const answerFile = (keysDir: string) => path.join(keysDir, "telegram-answer.json");

/** The CLI's side: leaves a request for the gateway and waits for its answer. */
export async function askGateway(
  keysDir: string,
  request: ChannelAsk,
  { timeoutMs = 20_000, pollMs = 200 }: { timeoutMs?: number; pollMs?: number } = {},
): Promise<ChannelAnswer | null> {
  const id = randomUUID();
  await fs.rm(answerFile(keysDir), { force: true });
  // Stopped (Ctrl+C) while it waits: the request, which can hold a token, goes with it.
  const drop = (signal: NodeJS.Signals) => {
    rmSync(requestFile(keysDir), { force: true });
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", drop);
  process.once("SIGTERM", drop);
  await replaceFile(requestFile(keysDir), JSON.stringify({ ...request, id, createdAt: Date.now() }), 0o600);
  const until = Date.now() + timeoutMs;
  try {
    while (Date.now() < until) {
      const body = readPrivate(answerFile(keysDir));
      if (body) {
        const answer = JSON.parse(body) as ChannelAnswer;
        if (answer.id === id) return answer;
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
    return null;
  } finally {
    process.off("SIGINT", drop);
    process.off("SIGTERM", drop);
    // A gateway that never took it must not find the token there later.
    await fs.rm(requestFile(keysDir), { force: true }).catch(() => {});
    await fs.rm(answerFile(keysDir), { force: true }).catch(() => {});
  }
}

/** How old a CLI request may be when the gateway takes it: older, its CLI gave up (or was killed) and it is dropped. */
export const REQUEST_MAX_AGE_MS = 60_000;

/** The gateway's side: the request waiting, taken (the file is removed before it is acted on). */
export async function takeRequest(keysDir: string): Promise<ChannelRequest | null> {
  const body = readPrivate(requestFile(keysDir));
  if (body === null) return null;
  await fs.rm(requestFile(keysDir), { force: true });
  try {
    const raw = JSON.parse(body) as Record<string, unknown>;
    const id = str(raw.id);
    if (!id) return null;
    const age = Date.now() - (typeof raw.createdAt === "number" ? raw.createdAt : 0);
    if (age > REQUEST_MAX_AGE_MS || age < -REQUEST_MAX_AGE_MS) return null;
    if (raw.action === "connect" && typeof raw.token === "string") return { id, action: "connect", token: raw.token };
    if (raw.action === "needs-you") return { id, action: "needs-you", on: raw.on === true };
    if (raw.action === "pair" || raw.action === "disconnect" || raw.action === "status")
      return { id, action: raw.action };
  } catch {}
  return null;
}

export async function answerRequest(keysDir: string, answer: ChannelAnswer, beforeWrite?: () => void) {
  beforeWrite?.();
  await replaceFile(answerFile(keysDir), JSON.stringify(answer), 0o600);
}
