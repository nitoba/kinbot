// (#245) Browsers send this app's sign-in cookie to every port of its host, so a page a bot serves on another port gets it
// too. The cookie alone is not enough here: a sign-in also gives this page a key (the `x-kinbot-key` answer header), kept
// in localStorage, which is this origin's own (so this port's), and sent back in a header with every request to the app.
// What the browser loads by itself (a picture, a download, an API link) carries a read ticket in its address instead, and
// a WebSocket offers the key as one of its protocols. None of them ever goes to another origin.

export const PAGE_KEY_HEADER = "x-kinbot-key";
const TICKET_HEADER = "x-kinbot-ticket";
const TICKET_PARAM = "kinbot_ticket";
const STORE = "kinbot.pageKey";
const HOP = "#kinbot-key=";
/** Where the service worker finds the key: it has no localStorage. Also this origin's own. Keep the two equal to sw.ts. */
export const KEY_CACHE = "bot-page-key";
const KEY_ENTRY = "/__kinbot-page-key__";
/** How often the page asks for a newer ticket; it takes one only past half its life, so addresses rarely change. */
const RENEW_MS = 30 * 60_000;

// Storage can be blocked (a private window, a policy): the key then lives as long as the page, and a reload asks to sign in.
let held: string | null = null;
let ticket: { value: string; expires: number; issued: number } | null = null;

export function pageKey(): string | null {
  try {
    return localStorage.getItem(STORE) ?? held;
  } catch {
    return held;
  }
}

/** Whether this browser kept the key: where storage is blocked, the page alone holds it. */
let stored = true;

function keep(key: string) {
  if (key !== pageKey()) ticket = null; // another session's
  held = key;
  try {
    localStorage.setItem(STORE, key);
    stored = localStorage.getItem(STORE) === key;
  } catch {
    stored = false;
  }
  tellWorker(key);
}

/** The worker fetches a notification's pictures and renews a push subscription with no page open. */
function tellWorker(key: string) {
  if (typeof caches === "undefined") return;
  caches
    .open(KEY_CACHE)
    .then((cache) => cache.put(KEY_ENTRY, new Response(key)))
    .catch(() => {});
}

/**
 * Loads the app again after signing in. Where storage is blocked the key crosses the reload in the address's hash, which is
 * never sent to a server and leaves the address before anything else runs: signing in always opens the app.
 */
export function reloadSignedIn() {
  if (!stored && held) location.hash = HOP + held;
  location.reload();
}

function landKey() {
  if (typeof location === "undefined" || !location.hash.startsWith(HOP)) return;
  const key = location.hash.slice(HOP.length);
  history.replaceState(history.state, "", location.pathname + location.search);
  if (held === null) held = key;
}

function takeTicket(value: string, now = Date.now()) {
  const expires = Number(value.split(".")[0]);
  if (!Number.isFinite(expires) || expires <= now) return;
  // The current one stays until half its life is gone: a new one would change every picture's address.
  if (ticket && ticket.expires > now && now - ticket.issued < (ticket.expires - ticket.issued) / 2) return;
  ticket = { value, expires, issued: now };
}

/** Whether an address is this app's own: only those get the key or a ticket. */
function own(url: string | URL): URL | null {
  try {
    const parsed = new URL(url, location.href);
    return parsed.origin === location.origin ? parsed : null;
  } catch {
    return null;
  }
}

/** The address with this session's read ticket, for something the browser loads by itself. Others' addresses as they are. */
export function withTicket(url: string): string;
export function withTicket(url: string | null | undefined): string | null | undefined;
export function withTicket(url: string | null | undefined) {
  if (!url || !ticket || typeof location === "undefined") return url;
  const parsed = own(url);
  if (!parsed || !/^\/(api|t3)\//.test(parsed.pathname)) return url;
  parsed.searchParams.set(TICKET_PARAM, ticket.value);
  return url.startsWith("/") ? parsed.pathname + parsed.search + parsed.hash : parsed.href;
}

/** The key, for a request `fetch` doesn't make (an upload that shows its progress). Only for this app's own addresses. */
export function keyHeaders(url: string): Record<string, string> {
  const key = pageKey();
  return key && own(url) ? { [PAGE_KEY_HEADER]: key } : {};
}

/** The protocols a WebSocket to this app offers: the key rides in one, and the server answers `kinbot`. */
export function socketProtocols(): string[] | undefined {
  const key = pageKey();
  return key ? ["kinbot", `kinbot-key.${key}`] : undefined;
}

/** The page's fetch, with the key on requests to this app, keeping whatever key or ticket an answer brings. */
export function installPageKey(target: typeof globalThis = globalThis) {
  landKey();
  const kept = pageKey();
  if (kept) tellWorker(kept);
  const native = target.fetch.bind(target);
  target.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" || input instanceof URL ? input : input.url;
    const key = pageKey();
    let request = init;
    if (key && own(url)) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has(PAGE_KEY_HEADER)) headers.set(PAGE_KEY_HEADER, key);
      request = { ...init, headers };
    }
    const response = await native(input, request);
    if (own(response.url || url)) {
      const given = response.headers.get(PAGE_KEY_HEADER);
      if (given) keep(given);
      const read = response.headers.get(TICKET_HEADER);
      if (read) takeTicket(read);
    }
    return response;
  };
  // The ticket is renewed by asking who this is, as the app does when it starts.
  const renew = () => {
    if (pageKey()) void target.fetch("/api/session", { cache: "no-store" }).catch(() => {});
  };
  setInterval(renew, RENEW_MS);
  if (typeof window === "undefined") return;
  // A computer that slept past the ticket's life, and another tab that signed in again.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && ticket && ticket.expires <= Date.now()) renew();
  });
  window.addEventListener("storage", (event) => {
    if (event.key !== STORE || !event.newValue || event.newValue === held) return;
    held = event.newValue;
    ticket = null;
    renew();
  });
}

type Listener = (event: MessageEvent) => void;

/**
 * An EventSource that sends the key: the browser's own can't send headers. It reads the stream with fetch and keeps the
 * parts the app uses: named events, `open` and `error`, `readyState`, and reconnecting after a dropped stream (an answer
 * that isn't a stream closes it, as the browser's does).
 */
class KeyedEventSource extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readonly withCredentials = false;
  readyState = 0;
  onopen: ((event: Event) => void) | null = null;
  onmessage: Listener | null = null;
  onerror: ((event: Event) => void) | null = null;
  private controller: AbortController | null = null;
  private retryMs = 3_000;
  private lastId = "";

  readonly url: string;

  constructor(url: string) {
    super();
    this.url = url;
    void this.connect();
  }

  close() {
    this.readyState = 2;
    this.controller?.abort();
  }

  private fire(event: Event) {
    this.dispatchEvent(event);
    if (event.type === "open") this.onopen?.(event);
    else if (event.type === "error") this.onerror?.(event);
    else if (event.type === "message") this.onmessage?.(event as MessageEvent);
  }

  private async connect() {
    if (this.readyState === 2) return;
    const controller = (this.controller = new AbortController());
    let dropped = true;
    try {
      const response = await fetch(this.url, {
        headers: { accept: "text/event-stream", ...(this.lastId ? { "last-event-id": this.lastId } : {}) },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok || !response.body || !/^text\/event-stream/i.test(response.headers.get("content-type") ?? "")) {
        dropped = false;
        this.readyState = 2;
        this.fire(new Event("error"));
        return;
      }
      this.readyState = 1;
      this.fire(new Event("open"));
      await this.read(response.body);
    } catch {
      /* dropped */
    }
    if (!dropped || this.readyState === 2 || controller.signal.aborted) return;
    this.readyState = 0;
    this.fire(new Event("error"));
    if (this.readyState !== 0) return; // a listener closed it
    setTimeout(() => void this.connect(), this.retryMs);
  }

  private async read(body: ReadableStream<Uint8Array>) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let type = "";
    let data: string[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r\n|\r|\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line === "") {
          if (data.length) {
            const event = new MessageEvent(type || "message", { data: data.join("\n"), lastEventId: this.lastId });
            if (this.readyState === 1) this.fire(event);
          }
          type = "";
          data = [];
          continue;
        }
        if (line.startsWith(":")) continue;
        const colon = line.indexOf(":");
        const field = colon < 0 ? line : line.slice(0, colon);
        const raw = colon < 0 ? "" : line.slice(colon + 1);
        const text = raw.startsWith(" ") ? raw.slice(1) : raw;
        if (field === "event") type = text;
        else if (field === "data") data.push(text);
        else if (field === "id" && !text.includes("\0")) this.lastId = text;
        else if (field === "retry" && /^\d+$/.test(text)) this.retryMs = Number(text);
      }
    }
  }
}

/** A stream of the app's events: with the key once the page has one, the browser's own EventSource before that. */
export function openEventSource(url: string): EventSource {
  if (pageKey() && own(url)) return new KeyedEventSource(url) as unknown as EventSource;
  return new EventSource(url);
}
