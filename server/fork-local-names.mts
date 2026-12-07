// fork: names like https://kinbot.localhost, served by a portless proxy on this machine (issue #88).
//
// The proxy connects to the gateway from the loopback and keeps the name in `Host`, and adds `X-Forwarded-For` (the
// client it saw), `-Proto`, `-Host` and `-Port`. The gateway used to read any of those headers as "this came through a
// tunnel" and refuse the request as remote. These helpers tell that proxy apart from a tunnel or a reverse proxy
// that carries somebody else's traffic:
//   - Only callers that already know the peer is on the loopback read forwarding headers (`forwardedFromThisMachine`
//     never looks at the socket, so a caller can't forget the peer check by calling it first).
//   - The headers are believed only if every hop of `X-Forwarded-For` is a loopback address: the client was on this
//     machine. A tunnel or a LAN client leaves its own address there, and Cloudflare, Tailscale and RFC 7239 add
//     headers of their own, which refuse the request outright.
//   - A name counts only if it is `<something>.localhost` (a browser resolves it to the loopback by itself and no
//     public DNS can serve it) or the exact host portless gave this process in `PORTLESS_URL`.

import type { IncomingHttpHeaders } from "node:http";

const LOOPBACK_ADDRESS = /^(?:127(?:\.\d{1,3}){3}|::1|::ffff:127(?:\.\d{1,3}){3})$/iu;
const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
const LOCALHOST_NAME = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+localhost$/u;
// Set by a tunnel or by a proxy that is not portless; any one of them means the traffic isn't from this machine.
const REMOTE_MARKERS = [
  "forwarded",
  "cf-ray",
  "cf-connecting-ip",
  "cf-access-jwt-assertion",
  "tailscale-user-login",
  "tailscale-funnel-request",
  "x-real-ip",
];

/** A host with its port taken off, lower case. Works for `name:443` and `[::1]:3780`. */
export const hostWithoutPort = (host: unknown): string =>
  String(host ?? "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/u, "");

/** The loopback addresses a socket's `remoteAddress` can show. */
export const loopbackPeer = (address: string | undefined): boolean => LOOPBACK_ADDRESS.test(address ?? "");

/** `<name>.localhost`, or the host of `PORTLESS_URL` when portless started this process. A port is ignored. */
export function localName(host: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const name = hostWithoutPort(host);
  if (LOCALHOST_NAME.test(name)) return true;
  if (!env.PORTLESS_URL) return false;
  try {
    return new URL(env.PORTLESS_URL).hostname.toLowerCase() === name;
  } catch {
    return false;
  }
}

/** Whether a host header names this machine: a loopback literal, or a local name. */
export const localHost = (host: unknown, env: NodeJS.ProcessEnv = process.env): boolean =>
  LOOPBACK_NAMES.has(hostWithoutPort(host)) || localName(host, env);

/**
 * Whether the forwarding headers (if any) describe a client on this machine. No headers is fine. Call it only after
 * the peer was found on the loopback: it reads headers the peer could have written itself.
 */
export function forwardedFromThisMachine(headers: IncomingHttpHeaders, env: NodeJS.ProcessEnv = process.env): boolean {
  if (REMOTE_MARKERS.some((name) => headers[name] !== undefined)) return false;
  const hops = String(headers["x-forwarded-for"] ?? "");
  if (hops && !hops.split(",").every((hop) => loopbackPeer(hop.trim()))) return false;
  const via = headers["x-forwarded-host"];
  if (
    via !== undefined &&
    !String(via)
      .split(",")
      .every((name) => localHost(name, env))
  )
    return false;
  const proto = headers["x-forwarded-proto"];
  if (proto !== undefined && !["http", "https"].includes(String(proto).trim().toLowerCase())) return false;
  return true;
}
