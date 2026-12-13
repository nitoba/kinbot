// (#300) A bot asks for an app a request needs (`app_connect`), and the chat shows "Connect Gmail" right there. Once the person
// connects it, the page sends the bot one message saying so, with an id made from the card's, so a reload (or another device)
// finds the card connected and the message is never sent twice. The chat doesn't show that message as a bubble: the card says
// "Gmail connected · Carrying on with your request…" in its place. The page, the gateway and the tests share this file.

import { plainText } from "./plain-text.mts";

export const APP_CONNECT_LIMITS = Object.freeze({ app: 40, why: 160 });
export const APP_CONNECTED_PREFIX = "app-connected:";

export const appConnectedMessageId = (cardId: string) => `${APP_CONNECTED_PREFIX}${cardId}`;
export const appConnectedCardId = (messageId: unknown): string | null =>
  typeof messageId === "string" && messageId.startsWith(APP_CONNECTED_PREFIX)
    ? messageId.slice(APP_CONNECTED_PREFIX.length) || null
    : null;

const line = (value: unknown) =>
  typeof value === "string" ? plainText(value).replace(/[<>]/gu, " ").replace(/\s+/gu, " ").trim() : "";
const norm = (value: string) => value.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The app's name and the bot's line, checked the same way where the call is made and where the card is drawn. */
export function appConnectWords(app: unknown, why: unknown): { app: string; why: string } | { error: string } {
  const name = line(app);
  const reason = line(why);
  if (!name) return { error: "app is required: the app's name as people know it." };
  if (name.length > APP_CONNECT_LIMITS.app) return { error: `app is at most ${APP_CONNECT_LIMITS.app} characters.` };
  if (reason.length > APP_CONNECT_LIMITS.why) return { error: `why is at most ${APP_CONNECT_LIMITS.why} characters.` };
  return { app: name, why: reason };
}

/** Whether an app the person has (by its name or slug) is the one the bot asked for. */
export function sameApp(asked: string, name: string, slug = ""): boolean {
  const want = norm(asked);
  return !!want && (norm(name) === want || norm(slug) === want);
}
