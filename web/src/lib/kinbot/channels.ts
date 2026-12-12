// (#74) Settings › Channels: the calls behind the screen (server/channel-routes.mts) and what state the Telegram card is in.
// The gateway never sends the token back: the screen only ever holds it while the person types it, until it is checked.
import { apiRequest } from "../api";

export type TelegramLinkState = "stopped" | "connecting" | "ok" | "offline" | "refused" | "conflict";

export type TelegramStatus = {
  connected: boolean;
  bot: { id: string; username: string; name: string } | null;
  owner: { name: string; pairedAt: string } | null;
  pairing: { expiresAt: string } | null;
  needsYou: boolean;
  voice: boolean;
  /** The bot the owner's chat talks to (a slug); null: the Main Bot. */
  answers: string | null;
  connectedAt: string | null;
  unreadable?: true;
  link: { state: TelegramLinkState; error: string | null; lastOkAt: string | null };
  waiting: number;
  working: number;
  toSend: number;
  lastReceivedAt: string | null;
};

type Made = { link: string; code: string; telegram: TelegramStatus };

const json = (body: unknown) => ({ method: "POST", body: JSON.stringify(body) });
const fresh = { cache: "no-store" } as const;

export const channelsApi = {
  /** Both channels at once (WhatsApp is absent on a second profile). */
  readAll: () => apiRequest<{ telegram: TelegramStatus; whatsapp?: WhatsAppStatus }>("/api/channels", fresh),
  connect: (token: string) => apiRequest<Made>("/api/channels/telegram", json({ token })),
  pair: () => apiRequest<Made>("/api/channels/telegram/pair", json({})),
  test: () => apiRequest<{ telegram: TelegramStatus }>("/api/channels/telegram/test", json({})).then((a) => a.telegram),
  set: (patch: { needsYou: boolean } | { voice: boolean } | { answers: string | null }) =>
    apiRequest<{ telegram: TelegramStatus }>("/api/channels/telegram", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }).then((answer) => answer.telegram),
  disconnect: () =>
    apiRequest<{ telegram: TelegramStatus }>("/api/channels/telegram", { method: "DELETE" }).then((a) => a.telegram),
};

/** A token as BotFather prints it (server/channel-config.mts' TELEGRAM_TOKEN): checked here before it leaves the page. */
export const TELEGRAM_TOKEN = /^\d{5,16}:[A-Za-z0-9_-]{30,64}$/u;

/**
 * What the Telegram card shows. `off`: nothing saved. `unreadable`: a token is saved but won't open here. `pairing`: a bot,
 * no owner yet. Then the link: `on` (also while the first long poll is still open), `reconnecting` (Telegram can't be
 * reached, or the bridge isn't running), `refused` (the token was revoked), `conflict` (another program reads the bot).
 */
export type TelegramStage = "off" | "unreadable" | "pairing" | "on" | "reconnecting" | "refused" | "conflict";

export function telegramStage(view: TelegramStatus): TelegramStage {
  if (view.unreadable) return "unreadable";
  if (!view.bot || !view.connected) return "off";
  if (!view.owner) return "pairing";
  if (view.link.state === "refused") return "refused";
  if (view.link.state === "conflict") return "conflict";
  if (view.link.state === "offline" || view.link.state === "stopped") return "reconnecting";
  return "on";
}

/** The queue in one line: what waits first, then what is being answered, then what goes out; null when nothing is in line. */
export function queueOf(view: Pick<TelegramStatus, "waiting" | "working" | "toSend">) {
  if (view.waiting > 0) return { key: "chan.queue.waiting", count: view.waiting } as const;
  if (view.working > 0) return { key: "chan.queue.working", count: view.working } as const;
  if (view.toSend > 0) return { key: "chan.queue.sending", count: view.toSend } as const;
  return null;
}

/** Why connecting failed, in the screen's words: the token is wrong (400, 401), or Telegram couldn't be reached. */
export function connectFailure(error: unknown): "wrong" | "unreachable" {
  const status = (error as { status?: number }).status;
  return status === 400 ? "wrong" : "unreachable";
}

// ── WhatsApp (#74): the owner's own number as a linked device ──

/**
 * What the WhatsApp card shows (server/channel-whatsapp-service.mts). `off`: nothing linked. `linking`: a QR to scan.
 * `on`: linked and connected. `reconnecting`: linked, WhatsApp can't be reached now. `dropped`: WhatsApp ended the link
 * (`dropped.reason`). `unreadable`: the sealed session won't open on this computer.
 */
export type WhatsAppStage = "off" | "linking" | "on" | "reconnecting" | "dropped" | "unreadable";
export type WhatsAppDrop = "logged-out" | "refused" | "replaced" | "expired" | "bad-session";

export type WhatsAppStatus = {
  stage: WhatsAppStage;
  session: boolean;
  owner: { name: string; number: string; pairedAt: string } | null;
  linkedAt: string | null;
  dropped: { reason: WhatsAppDrop; at: string } | null;
  needsYou: boolean;
  voice: boolean;
  answers: string | null;
  unreadable?: true;
  /** A link was let go without reaching WhatsApp: the phone may still list Kinbot under Linked devices. */
  unlinkOnPhone?: true;
  /** The QR's contents while linking; null otherwise. */
  qr: string | null;
  link: { state: TelegramLinkState; error: string | null; lastOkAt: string | null };
  waiting: number;
  working: number;
  toSend: number;
  lastReceivedAt: string | null;
};

type WhatsAppAnswer = { whatsapp: WhatsAppStatus };
const whatsapp = (answer: WhatsAppAnswer) => answer.whatsapp;

export const whatsappApi = {
  /** A new link by QR; `risk` says the owner read that Meta may block the number. */
  connect: () => apiRequest<WhatsAppAnswer>("/api/channels/whatsapp", json({ risk: true })).then(whatsapp),
  test: () => apiRequest<WhatsAppAnswer>("/api/channels/whatsapp/test", json({})).then(whatsapp),
  set: (patch: { needsYou: boolean } | { voice: boolean } | { answers: string | null }) =>
    apiRequest<WhatsAppAnswer>("/api/channels/whatsapp", { method: "PATCH", body: JSON.stringify(patch) }).then(
      whatsapp,
    ),
  disconnect: () => apiRequest<WhatsAppAnswer>("/api/channels/whatsapp", { method: "DELETE" }).then(whatsapp),
};
