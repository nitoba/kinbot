// (#245) Browsers don't tell ports apart when they send cookies: a page on another port of the same host (a bot's dev
// server) receives the sign-in cookie, and whoever serves it could send it back and be the owner. So the cookie alone
// is never enough. A sign-in also hands the page a key, which it keeps in localStorage (one per origin, so per port) and
// sends in a header; the server keeps only its hash, bound to the session. Another port never sees it: it travels in a
// header or a WebSocket protocol of this origin only, and pages here send no Referer to other origins.
//
// What the browser loads by itself (a picture, a download, a link to the app's API) can't send a header. For those, a
// short-lived ticket in the address, made from the key a request showed, and good only for those few reads
// (shared/page-ticket.mts): whoever is handed one, in a link the owner copied, can't read anything else with it.
//
// T3's own files (`/t3/…/api/assets/<signed>/…`) need neither: T3 signs each address, for an hour, and refuses any other,
// so a cookie alone reads none of them. They never carry a ticket either: one may be a page a bot wrote, which runs its
// scripts (sandboxed) and can read its own address.
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { TICKET_PARAM, takesTicket } from "../shared/page-ticket.mts";
import { safeEqual } from "./safe-equal.mts";

/** The header a page sends its key in, and the one a sign-in answers it in. */
export const PAGE_KEY_HEADER = "x-kinbot-key";
/** The header `/api/session` answers a read ticket in. */
export const PAGE_TICKET_HEADER = "x-kinbot-ticket";
/** A WebSocket can't send headers: the page offers `kinbot` and `kinbot-key.<key>`, and the server picks `kinbot`. */
export const KEY_PROTOCOL = "kinbot-key.";
/** With it, how long that ticket lasts, in milliseconds: the page's own clock may be wrong. */
export const PAGE_TICKET_LIFE_HEADER = "x-kinbot-ticket-life";
/** The longest a ticket lasts. Each ends on a whole window, at least one away, so the same key gets the same ticket for a
 * whole window: a picture keeps its address, and the browser's copy of it, however often the page is opened. */
export const TICKET_MS = 12 * 3600_000;
const TICKET_WINDOW_MS = TICKET_MS / 2;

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

/** A ticket counts only where the browser asks by itself, and to read: never on a write or a WebSocket. */
export function presentedTicket(req: Pick<IncomingMessage, "headers" | "method" | "url">): string | null {
  if ((req.method !== "GET" && req.method !== "HEAD") || req.headers.upgrade) return null;
  const { pathname, searchParams } = new URL(req.url ?? "/", "http://x");
  return takesTicket(pathname) ? searchParams.get(TICKET_PARAM) : null;
}

const ticketSignature = (secret: string, keyHash: string, exp: number) =>
  createHmac("sha256", secret).update(`page-ticket|${keyHash}|${exp}`).digest("base64url");

/** A read ticket for the key with this hash, good while its session keeps that key; signed with a secret only the server has. */
export function mintTicket(secret: string, keyHash: string, now = Date.now()) {
  const exp = (Math.floor(now / TICKET_WINDOW_MS) + 2) * TICKET_WINDOW_MS;
  return { ticket: `${exp}.${ticketSignature(secret, keyHash, exp)}`, lifeMs: exp - now };
}
export type PageTicket = ReturnType<typeof mintTicket>;

/** Whether it is a live ticket of one of these keys. */
export function ticketValid(secret: string, keyHashes: () => string[], ticket: string | null, now = Date.now()) {
  if (!ticket || !secret) return false;
  const dot = ticket.indexOf(".");
  const exp = Number(ticket.slice(0, dot));
  if (dot < 1 || !Number.isSafeInteger(exp) || exp <= now || exp > now + TICKET_MS) return false;
  return keyHashes().some((hash) => safeEqual(ticket.slice(dot + 1), ticketSignature(secret, hash, exp)));
}

/** Whether a request shows the second secret of its session: the key (anything), a ticket, or T3's signature (reads only). */
export function showsSecondSecret(
  req: Pick<IncomingMessage, "headers" | "method" | "url">,
  {
    keyHashes,
    ticketSecret,
    now = Date.now(),
  }: {
    /** The hashes of the keys this session has now. */
    keyHashes: () => string[];
    ticketSecret: string;
    now?: number;
  },
) {
  const key = presentedKey(req);
  if (key && keyHashes().some((hash) => safeEqual(hashPageKey(key), hash))) return true;
  return signedAsset(req) || ticketValid(ticketSecret, keyHashes, presentedTicket(req), now);
}
