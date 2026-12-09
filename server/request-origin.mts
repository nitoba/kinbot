import type { IncomingHttpHeaders } from "node:http";
import { localName, loopbackPeer, ownOrigin, viaLocalProxy } from "./local-names.mts";

// A signed-in browser attaches its Access cookie to requests that other websites start, and
// browsers don't apply the same-origin policy to WebSockets. So being authenticated isn't enough:
// anything that can change state must also have come from this app.
export function allowedOrigins(env = process.env) {
  return new Set(
    String(env.ALLOWED_ORIGINS ?? "")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
  );
}

export function sameOriginRequest(
  req: { headers: IncomingHttpHeaders; socket?: { remoteAddress?: string } },
  { allowed = new Set(), allowLoopback = false }: { allowed?: Set<string>; allowLoopback?: boolean } = {},
): boolean {
  const origin = req.headers.origin;
  // Scripts, curl and the Bots' tools send no Origin. They still need a valid credential.
  if (origin === undefined) return req.headers["sec-fetch-site"] !== "cross-site";
  if (allowed.has(origin)) return true;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (allowLoopback && ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) return true;
  // The page's name reached us through a portless proxy on this machine (issue #88). The dev server behind it
  // rewrites `Host`, so the name the proxy saw is in X-Forwarded-Host. The client can write that header too (portless
  // keeps it), so it counts only when it is this process's own name (PORTLESS_URL), and the Origin must be exactly
  // PORTLESS_URL's origin: scheme and port come from there, never from the header, so another *.localhost page (or one
  // on another port of the same name) can't get past it (server/local-names.mts).
  if (allowLoopback && loopbackPeer(req.socket?.remoteAddress) && viaLocalProxy(req.headers)) {
    const via = String(req.headers["x-forwarded-host"]).split(",")[0].trim();
    if (localName(via) && parsed.origin === ownOrigin()) return true;
  }
  return parsed.host === req.headers.host;
}
