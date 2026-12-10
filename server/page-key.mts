// (#245) Browsers don't tell ports apart when they send cookies: a page on another port of the same host (a bot's dev
// server) receives the sign-in cookie, and whoever serves it could send it back and be the owner. So the cookie alone
// is never enough. A sign-in also hands the page a key, which it keeps in localStorage (one per origin, so per port) and
// sends in a header; the server keeps only its hash, bound to the session. Another port never sees it: it travels in a
// header or a WebSocket protocol of this origin only, and pages here send no Referer to other origins.
//
// What the browser loads by itself (a picture, a download, a link to the app's API) can't send a header. For those, a
// short-lived ticket in the address, minted for this session from a request that showed the key, and good only to read.
//
// T3's own files (`/t3/…/api/assets/<signed>/…`) need neither: T3 signs each address, for an hour, and refuses any other,
// so a cookie alone reads none of them. They never carry a ticket either: one may be a page a bot wrote, which runs its
// scripts (sandboxed) and can read its own address.
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { safeEqual } from "./safe-equal.mts";

/** The header a page sends its key in, and the one a sign-in answers it in. */
export const PAGE_KEY_HEADER = "x-kinbot-key";
/** The header `/api/session` answers a read ticket in. */
export const PAGE_TICKET_HEADER = "x-kinbot-ticket";
/** A WebSocket can't send headers: the page offers `kinbot` and `kinbot-key.<key>`, and the server picks `kinbot`. */
export const KEY_PROTOCOL = "kinbot-key.";
/** Where a ticket rides in an address. */
export const TICKET_PARAM = "kinbot_ticket";
/** Long enough that a picture's address rarely changes; it still ends with the session, and only reads. */
export const TICKET_MS = 12 * 3600_000;

export const newPageKey = () => randomBytes(32).toString("base64url");
export const hashPageKey = (key: string) => createHash("sha256").update(key).digest("hex");

const KEY_SHAPE = /^[A-Za-z0-9_-]{16,128}$/;

/** The key a request shows: its header, or for a WebSocket one of the protocols it offers. */
export function presentedKey(req: Pick<IncomingMessage, "headers">): string | null {
  const header = req.headers[PAGE_KEY_HEADER];
  if (typeof header === "string" && KEY_SHAPE.test(header)) return header;
  for (const offered of String(req.headers["sec-websocket-protocol"] ?? "").split(",")) {
    const value = offered.trim();
    if (value.startsWith(KEY_PROTOCOL) && KEY_SHAPE.test(value.slice(KEY_PROTOCOL.length)))
      return value.slice(KEY_PROTOCOL.length);
  }
  return null;
}

/** An address T3 signed for one file: `/api/assets/<claims>.<signature>/…`, read only, with nothing encoded to climb out of it. */
function signedAsset(req: Pick<IncomingMessage, "headers" | "method" | "url">) {
  if ((req.method !== "GET" && req.method !== "HEAD") || req.headers.upgrade) return false;
  const { pathname } = new URL(req.url ?? "/", "http://x");
  return (
    /^\/t3\/(environments\/[^/]+\/)?api\/assets\/[^/.]+\.[^/.]+\/./.test(pathname) && !/%2f|%5c|%2e%2e/i.test(pathname)
  );
}

/** A ticket counts only on a plain read: GET or HEAD, never a WebSocket (which writes). */
export function presentedTicket(req: Pick<IncomingMessage, "headers" | "method" | "url">): string | null {
  if ((req.method !== "GET" && req.method !== "HEAD") || req.headers.upgrade) return null;
  return new URL(req.url ?? "/", "http://x").searchParams.get(TICKET_PARAM);
}

const ticketSignature = (secret: string, binding: string, exp: number) =>
  createHmac("sha256", secret).update(`page-ticket|${binding}|${exp}`).digest("base64url");

/** A read ticket for the session `binding` names, signed with a secret only the server has. */
export function mintTicket(secret: string, binding: string, now = Date.now()) {
  const exp = now + TICKET_MS;
  return `${exp}.${ticketSignature(secret, binding, exp)}`;
}

export function ticketValid(secret: string, binding: string, ticket: string | null, now = Date.now()) {
  if (!ticket || !secret) return false;
  const dot = ticket.indexOf(".");
  const exp = Number(ticket.slice(0, dot));
  if (dot < 1 || !Number.isSafeInteger(exp) || exp <= now || exp > now + TICKET_MS) return false;
  return safeEqual(ticket.slice(dot + 1), ticketSignature(secret, binding, exp));
}

/** Whether a request shows the second secret of its session: the key (anything), a ticket, or T3's signature (reads only). */
export function showsSecondSecret(
  req: Pick<IncomingMessage, "headers" | "method" | "url">,
  {
    keyMatches,
    ticketSecret,
    binding,
    now = Date.now(),
  }: {
    keyMatches: (key: string) => boolean;
    ticketSecret: string;
    binding: string;
    now?: number;
  },
) {
  const key = presentedKey(req);
  if (key && keyMatches(key)) return true;
  return signedAsset(req) || ticketValid(ticketSecret, binding, presentedTicket(req), now);
}
