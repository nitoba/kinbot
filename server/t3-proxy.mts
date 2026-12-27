import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import { environmentPath, type EnvironmentTarget } from "./environment-routes.mts";
import { encodeBody, isCompressible, pickEncoding } from "./static-compression.mts";
import {
  createPendingQueue,
  MAX_CLIENT_BUFFERED_BYTES,
  MAX_UPSTREAM_BUFFERED_BYTES,
  MAX_WS_PAYLOAD,
  messageBytes,
  sendWithin,
} from "./ws-limits.mts";
import type { HttpError } from "./routes/router.mts";
import {
  CLOSE_BUSY,
  clearProfileRequests,
  mayForward,
  PREVIEW_CONTROL_PATH,
  PREVIEW_STREAM_PATH,
  previewRequest,
  RECHECK_MS,
  refuse,
  streamKey,
  type PreviewGate,
  type PreviewRequest,
  type StreamRegistry,
} from "./preview-gate.mts";
import { PAGE_KEY_HEADER } from "./page-key.mts";
import type { T3Watch } from "./action-log-t3.mts";
import type { PageGate } from "./bot-pause-gate.mts";

/** (#67) What the gateway takes out of text on its way to a page (`createMasker`): a secret a bot printed. */
export type TextMask = {
  maskBody: (body: Buffer) => Buffer;
  maskJsonText: (raw: string) => string;
  mask: (text: string) => string;
  pendingStart: (text: string) => number;
};

/**
 * (#180) The header the page sends when it fetches a file to show it as text (`WorkspaceResource`): the answer is masked. A download
 * or an "Open" of the same file doesn't send it and gets the file as it is, so nothing masked is ever saved over the original.
 */
export const PREVIEW_HEADER = "x-kinbot-preview";
/** What says a preview holds only the beginning of the file, so the page can say it too. */
export const PREVIEW_CUT_HEADER = "x-kinbot-preview-cut";
/** How much of a file a text preview shows, and where its last whole line must be found (else it ends mid-line). */
export const PREVIEW_MASK_MAX = 4 * 1024 * 1024;
const PREVIEW_LINE_MAX = 64 * 1024;
/** A page is one thing: cut, it breaks. It is shown whole up to here, and past it not at all (413), which the page says. */
const PREVIEW_PAGE_MAX = 32 * 1024 * 1024;

// ---------- T3 HTTP proxy ----------
/** Whether a redirect stays at the address it was asked at. */
function staysHere(location: string) {
  try {
    return new URL(location, "http://here.invalid").origin === "http://here.invalid";
  } catch {
    return false;
  }
}

/** The start of a file as the page shows it as text, masked. `cut`: there was more than `max`, and `received` goes past it. */
export function maskedPreview(received: Buffer, { cut, max, mask }: { cut: boolean; max: number; mask: TextMask }) {
  if (cut) {
    const line = received.lastIndexOf(10, max - 1) + 1;
    let end = line > max - PREVIEW_LINE_MAX ? line : max;
    while (end < received.length && (received[end]! & 0xc0) === 0x80) end--; // not through a character
    received = received.subarray(0, end);
  }
  const text = received.toString("utf8");
  // Where it was cut, the start of a secret is left out: the rest of it isn't here for the mask to know it by. (A longer tail
  // is a whole one, such as a key block with no end, which the mask hides.)
  const pending = cut ? mask.pendingStart(text) : text.length;
  const shown = text.length - pending > PREVIEW_LINE_MAX ? text : text.slice(0, pending);
  const masked = mask.mask(shown);
  return masked === text ? received : Buffer.from(masked, "utf8");
}

export async function proxyT3(
  req: IncomingMessage,
  res: ServerResponse,
  t3Path: string,
  target: EnvironmentTarget,
  {
    maxBytes,
    mask,
  }: {
    /** Stop a response that grows past this (a stream download). */ maxBytes?: number;
    /** (#67) Masks a secret in a page of chat history. */ mask?: TextMask;
  } = {},
) {
  const abort = new AbortController(); // a page that left stops the read from T3
  res.once("close", () => abort.abort());
  const headers = { ...req.headers };
  const preview = headers[PREVIEW_HEADER]; // "text", or "page" for HTML
  delete headers[PREVIEW_HEADER];
  delete headers.host;
  delete headers.cookie;
  delete headers[PAGE_KEY_HEADER]; // (#245) this gateway's, never another machine's
  delete headers.connection;
  headers.authorization = `Bearer ${target.token}`;
  delete headers["cf-access-jwt-assertion"];
  // Node's fetch streams a request body from any async iterable (with duplex: "half"), which the DOM's RequestInit doesn't describe.
  const upstream = await fetch(target.baseUrl + t3Path, {
    method: req.method,
    headers: headers as Record<string, string>,
    body: (req.method === "GET" || req.method === "HEAD" ? undefined : req) as unknown as BodyInit | undefined,
    duplex: "half",
    redirect: "manual",
    signal: abort.signal,
  } as RequestInit);
  const out: Record<string, string> = {};
  upstream.headers.forEach((v, k) => {
    if (!["content-encoding", "content-length", "transfer-encoding", "connection", "set-cookie"].includes(k))
      out[k] = v;
  });
  // (#245) A page's fetch takes its key along when it follows a redirect, so one that leaves this origin isn't passed on.
  if (out.location && !staysHere(out.location)) delete out.location;
  // A page of chat history is about 800 kB of JSON, and nothing between here and a phone compresses it.
  if (
    req.method === "GET" &&
    t3Path.startsWith("/api/orchestration/") &&
    upstream.status === 200 &&
    /^application\/json(;|$)/.test(out["content-type"] ?? "")
  ) {
    const received = Buffer.from(await upstream.arrayBuffer());
    const raw = mask ? mask.maskBody(received) : received; // (#67) a secret in the history reaches the page masked
    const encoding = isCompressible(".json", raw.length) ? pickEncoding(req.headers["accept-encoding"]) : "identity";
    const encoded = encoding === "br" || encoding === "gzip";
    const body = encoded ? await encodeBody(raw, encoding) : raw;
    res.writeHead(200, {
      ...out,
      vary: [out.vary, "Accept-Encoding"].filter(Boolean).join(", "),
      ...(encoded ? { "content-encoding": encoding } : {}),
      "content-length": body.length,
    });
    return res.end(body);
  }
  if (
    mask &&
    (preview === "text" || preview === "page") &&
    req.method === "GET" &&
    upstream.status === 200 // whatever its type: the page reads it as text, and a `.env` may come as octet-stream
  ) {
    // Read up to the cap. A larger text is shown up to there, and says so; what was read is masked, the rest never reaches the page
    // this way (its download is whole).
    const page = preview === "page";
    const max = page ? PREVIEW_PAGE_MAX : PREVIEW_MASK_MAX;
    const reader = upstream.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let cut = false;
    for (;;) {
      if (!reader) break;
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > max) {
        cut = true;
        await reader.cancel().catch(() => {});
        break;
      }
    }
    if (cut && page) {
      res.writeHead(413, { "cache-control": "no-store", [PREVIEW_CUT_HEADER]: "1" });
      return res.end();
    }
    const body = maskedPreview(Buffer.concat(chunks), { cut, max, mask });
    res.writeHead(200, {
      ...out,
      "cache-control": "no-store",
      "content-length": body.length,
      ...(cut ? { [PREVIEW_CUT_HEADER]: "1" } : {}),
    });
    return res.end(body);
  }
  res.writeHead(upstream.status, out);
  if (upstream.body) {
    let sent = 0;
    try {
      for await (const chunk of upstream.body) {
        sent += chunk.length;
        if (maxBytes !== undefined && sent > maxBytes) {
          res.destroy();
          return;
        } // The cap
        // a slow page makes T3 wait, instead of this process holding what it hasn't taken.
        if (!res.write(chunk))
          await new Promise<void>((resolve) => {
            const done = () => {
              res.off("drain", done);
              res.off("close", done);
              resolve();
            };
            res.on("drain", done);
            res.on("close", done);
          });
        if (res.destroyed) return;
      }
    } catch (error) {
      if (abort.signal.aborted) return;
      throw error;
    }
  }
  res.end();
}

// ---------- T3 browser stream (the Bots' computer screen) ----------
// a Bot's own thread and tab only, read-only except on the control route, quality capped per use (server/preview-gate.mts, #119).
function proxyPreviewStream(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  url: URL,
  environment: EnvironmentTarget,
  request: PreviewRequest | null,
  environmentId: string | null,
  gate: PreviewGate,
  registry: StreamRegistry,
  recheckMs: number,
  session: string,
) {
  wss.handleUpgrade(req, socket, head, (client) => {
    const queue = createPendingQueue<{ data: RawData; binary: boolean }>(MAX_UPSTREAM_BUFFERED_BYTES);
    let upstream: WebSocket | null = null;
    let slot: { key: string; id: number } | null = null;
    let recheck: ReturnType<typeof setInterval> | undefined;
    const leave = () => {
      if (recheck) clearInterval(recheck);
      if (slot) registry.close(slot.key, slot.id);
      slot = null;
    };
    const close = (code: number, reason?: unknown) => {
      leave();
      try {
        client.close(code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 ? code : 1011, String(reason ?? ""));
      } catch {}
      try {
        upstream?.close();
      } catch {}
    };
    client.on("message", (data, isBinary) => {
      if (!request || !mayForward(request.use, data, isBinary)) return;
      if (upstream?.readyState === WebSocket.OPEN)
        sendWithin(upstream, data, MAX_UPSTREAM_BUFFERED_BYTES, { binary: isBinary });
      else if (!upstream || upstream.readyState === WebSocket.CONNECTING) {
        if (!queue.push({ data, binary: isBinary }, messageBytes(data))) client.terminate();
      }
    });
    client.on("close", () => {
      leave();
      try {
        upstream?.close();
      } catch {}
    });
    client.on("error", () => {
      leave();
      try {
        upstream?.close();
      } catch {}
    });
    void (async () => {
      if (!request) return close(4403, "Name a thread and a tab.");
      const verdict = await gate(environmentId, request);
      if (!verdict.ok) return refuse(client, verdict);
      if (client.readyState !== WebSocket.OPEN) return;
      // a tab has a few viewers at most; each is an encode on the host.
      const key = streamKey(environment.baseUrl, request);
      const id = registry.open(key);
      if (id === null) return close(CLOSE_BUSY, "Too many devices are watching this browser.");
      slot = { key, id };
      // The verdict holds for as long as the stream does: a thread that stopped being a Bot's, or a tab that closed, ends it.
      recheck = setInterval(() => {
        void gate(environmentId, request).then((again) => {
          if (!again.ok) {
            leave();
            refuse(client, again);
            try {
              upstream?.close();
            } catch {}
          }
        });
      }, recheckMs);
      recheck.unref?.();
      const target = new URL(environment.baseUrl.replace(/^http/, "ws") + PREVIEW_STREAM_PATH);
      for (const [k, v] of request.query) target.searchParams.set(k, v);
      const next = new WebSocket(target, { headers: { authorization: `Bearer ${environment.token}` } });
      upstream = next;
      next.on("open", () => {
        for (const m of queue.drain()) sendWithin(next, m.data, MAX_UPSTREAM_BUFFERED_BYTES, { binary: m.binary });
      });
      next.on("message", (data, isBinary) => {
        // Who holds control, as T3 says it (an upload is taken only while a person holds it).
        if (!isBinary && request.use === "control" && slot) {
          const text = data.toString();
          if (text.includes('"control"')) {
            try {
              const message = JSON.parse(text) as { type?: unknown; controller?: unknown };
              if (message.type === "control") {
                if (message.controller === "you") registry.hold(slot.key, slot.id, session);
                else registry.release(slot.key, slot.id);
              }
            } catch {}
          }
        }
        sendWithin(client, data, MAX_CLIENT_BUFFERED_BYTES, { binary: isBinary });
      });
      next.on("close", (code, reason) => close(code, reason));
      next.on("unexpected-response", (_r, res) => close(4000 + (res.statusCode! % 1000), `upstream ${res.statusCode}`));
      next.on("error", () => close(1011, "upstream error"));
    })();
  });
}

// ---------- T3 WebSocket proxy ----------
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });
/** Chats are text and shrink about 7×. Without context takeover, short messages go out as they are. */
const chatWss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_WS_PAYLOAD,
  perMessageDeflate: { serverNoContextTakeover: true, clientNoContextTakeover: true },
});

export async function upgradeT3(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  url: URL,
  {
    authed,
    resolveEnvironment,
    previewGate,
    streams,
    recheckMs = RECHECK_MS,
    sessionOf = () => "none",
    mask,
    watch,
    gate,
  }: {
    /** (section 54) What the page may start: a paused bot's messages are kept instead. */
    gate?: PageGate;
    /** (stage 4) Told what the page asks and what T3 answers, for the action log; one per connection. */
    watch?: (environmentId: string | null) => T3Watch;
    /** (#67) Masks a secret in a frame T3 sends to the page. */
    mask?: TextMask;
    authed: (req: IncomingMessage) => Promise<boolean>;
    resolveEnvironment: (environmentId: string | null) => Promise<EnvironmentTarget>;
    /** Which tabs a stream may show (a Bot's own). */
    previewGate: PreviewGate;
    /** Viewers per tab, and who holds control. */
    streams: StreamRegistry;
    /** How often an open stream is checked against the gate again. */
    recheckMs?: number;
    /** Who the request is (a hash of its session), so control and an upload belong to one session. */
    sessionOf?: (req: IncomingMessage) => string;
  },
) {
  let route;
  try {
    route = environmentPath(url.pathname);
  } catch {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  const isPreview = route.path === PREVIEW_STREAM_PATH || route.path === PREVIEW_CONTROL_PATH;
  if ((route.path !== "/ws" && !isPreview) || !(await authed(req).catch(() => false))) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    return socket.destroy();
  }
  let environment: EnvironmentTarget;
  try {
    environment = await resolveEnvironment(route.environmentId);
  } catch (error) {
    socket.end(`HTTP/1.1 ${(error as HttpError).status ?? 502} Environment unavailable\r\nConnection: close\r\n\r\n`);
    return;
  }
  if (isPreview)
    return proxyPreviewStream(
      req,
      socket,
      head,
      url,
      environment,
      previewRequest(url.searchParams, route.path === PREVIEW_CONTROL_PATH),
      route.environmentId,
      previewGate,
      streams,
      recheckMs,
      sessionOf(req),
    );
  chatWss.handleUpgrade(req, socket, head, (client) => {
    const target = new URL(environment.baseUrl.replace(/^http/, "ws") + "/ws");
    target.searchParams.set("orchestrationProtocol", "2");
    target.searchParams.set("clientSurface", "web");
    target.searchParams.set("clientAppVersion", "bot-0.1.0");
    const upstream = new WebSocket(target, { headers: { authorization: `Bearer ${environment.token}` } });
    const queue = createPendingQueue<RawData | string>(MAX_UPSTREAM_BUFFERED_BYTES);
    const watched = watch?.(route.environmentId);
    upstream.on("open", () => {
      for (const m of queue.drain()) sendWithin(upstream, m, MAX_UPSTREAM_BUFFERED_BYTES);
    });
    const forward = (out: RawData | string, words: string) => {
      watched?.fromPage(words);
      if (upstream.readyState === WebSocket.OPEN) sendWithin(upstream, out, MAX_UPSTREAM_BUFFERED_BYTES);
      else if (upstream.readyState === WebSocket.CONNECTING && !queue.push(out, messageBytes(out))) client.terminate();
    };
    client.on("message", (data, isBinary) => {
      const msg = isBinary ? data : data.toString();
      // T3's `preview.clearProfile` deletes a profile's whole folder, which every tab and bot on it shares. Kinbot's own
      // clear goes through the gateway's route, which asks for a confirmation token; the raw socket never carries it.
      // A binary frame is read the same, and a batch (an array of requests) is read whole: one clear in it refuses the frame.
      const asText =
        typeof msg === "string"
          ? msg
          : (Array.isArray(msg) ? Buffer.concat(msg) : Buffer.from(msg as ArrayBuffer)).toString("utf8");
      const refused = clearProfileRequests(asText);
      if (refused) {
        for (const id of refused)
          client.send(
            JSON.stringify({
              _tag: "Exit",
              requestId: id,
              exit: {
                _tag: "Failure",
                cause: [
                  {
                    _tag: "Fail",
                    error: { message: "Clearing a browser profile goes through Kinbot's confirmation." },
                  },
                ],
              },
            }),
          );
        return;
      }
      const asked = gate?.(route.environmentId, asText);
      if (!asked) return forward(msg, asText);
      void asked.then(
        ({ pass, answers }) => {
          if (client.readyState === WebSocket.OPEN) for (const answer of answers) client.send(answer);
          if (pass !== null) forward(pass, pass);
        },
        (error: Error) => {
          console.error("pause gate:", error.message);
          client.terminate(); // nothing was sent: the page connects again and sees that
        },
      );
    });
    upstream.on("message", (data, isBinary) => {
      const text = isBinary ? null : data.toString();
      if (text !== null) watched?.fromT3(text);
      sendWithin(client, text === null ? data : mask ? mask.maskJsonText(text) : text, MAX_CLIENT_BUFFERED_BYTES);
    });
    const closeBoth = () => {
      try {
        client.close();
      } catch {}
      try {
        upstream.close();
      } catch {}
    };
    upstream.on("close", closeBoth);
    upstream.on("error", (e) => {
      console.error("upstream ws error", e.message);
      closeBoth();
    });
    client.on("close", closeBoth);
    client.on("error", closeBoth);
  });
}
