// fork: names like https://kinbot.localhost, served by a portless proxy on this machine (issue #88).
//
// The proxy connects to the gateway from the loopback and keeps the name in `Host`, and adds `X-Forwarded-For` (the
// client it saw, appended to whatever the client sent), `-Proto`, `-Host` and `-Port`. portless keeps an
// `X-Forwarded-Host/-Proto/-Port` a client sent, so none of them proves anything by itself. The gateway used to read
// any of those headers as "this came through a tunnel" and refuse the request as remote. These helpers tell that
// proxy apart from a tunnel or a reverse proxy that carries somebody else's traffic:
//   - Only callers that already know the peer is on the loopback read forwarding headers (`forwardedFromThisMachine`
//     never looks at the socket, so a caller can't forget the peer check by calling it first).
//   - A name counts only if it is the host this process was given: the host of `PORTLESS_URL` (portless sets it for
//     the apps it starts; `PORTLESS_URL=$(portless get kinbot)` gives it to a gateway started by hand). "Any
//     `*.localhost`" is not enough: another page on the machine has such a name too.
//   - `PORTLESS_URL`'s host must end in `.localhost`, or in a TLD listed in `PORTLESS_TLD` (portless's own variable
//     for a custom TLD, so the TLD is enabled on purpose). Anything else, such as `https://bot.example.com`, is
//     ignored, so the variable can't make a public name look local.
//   - The headers are believed only if every hop of `X-Forwarded-For` is a loopback address: the client was on this
//     machine. A tunnel or a LAN client leaves its own address there, and Cloudflare, Tailscale and RFC 7239 add
//     headers of their own, which refuse the request outright.
//   - `viaLocalProxy` is the exact shape portless produces (loopback hops, a known `X-Forwarded-Host`); the places
//     that used to refuse any forwarding header accept nothing looser than that.

import type { IncomingHttpHeaders } from "node:http";

const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const LOOPBACK_ADDRESS = new RegExp(`^(?:127(?:\\.${OCTET}){3}|::1|::ffff:127(?:\\.${OCTET}){3})$`, "iu");
const LOOPBACK_NAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);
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

/** A host with its port taken off, lower case. Works for `name:443` and `[::1]:3780`. A trailing dot is kept. */
export const hostWithoutPort = (host: unknown): string =>
  String(host ?? "")
    .trim()
    .toLowerCase()
    .replace(/:\d+$/u, "");

/** The loopback addresses a socket's `remoteAddress` (or a forwarded hop) can show: 127.0.0.0/8, ::1, and the mapped form. */
export const loopbackPeer = (address: string | undefined): boolean => LOOPBACK_ADDRESS.test(address ?? "");

/** The one name this process answers to besides the loopback literals: the host of a valid `PORTLESS_URL`, or null. */
export function ownName(env: NodeJS.ProcessEnv = process.env): string | null {
  if (!env.PORTLESS_URL) return null;
  let url: URL;
  try {
    url = new URL(env.PORTLESS_URL);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  const tlds = String(env.PORTLESS_TLD ?? "")
    .split(",")
    .map((tld) => tld.trim().toLowerCase().replace(/^\./u, ""))
    .filter((tld) => /^[a-z][a-z0-9-]*$/u.test(tld));
  const suffixes = ["localhost", ...tlds];
  // A label in front of the TLD, and no trailing dot: `kinbot.localhost.` is another name in DNS.
  return suffixes.some((tld) => host.endsWith(`.${tld}`) && host.length > tld.length + 1) ? host : null;
}

/** The exact origin of `PORTLESS_URL` (scheme, own name and port), or null when there is no valid own name. */
export function ownOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  return ownName(env) === null ? null : new URL(env.PORTLESS_URL!).origin;
}

/** Whether `host` (a Host or X-Forwarded-Host value, port ignored) is this process's own name from `PORTLESS_URL`. */
export function localName(host: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  const own = ownName(env);
  return own !== null && hostWithoutPort(host) === own;
}

/** Whether a host header names this machine: a loopback literal, or this process's own name. */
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

/**
 * The exact shape of a request a portless proxy on this machine passes on: forwarding headers that all name this
 * machine, `X-Forwarded-For` with loopback hops only, and `X-Forwarded-Host` naming this process's own name. A request
 * with only some of them (a lone `X-Forwarded-Proto`, say) is not this. Call it only after the peer was found on the
 * loopback. The client can still have written these headers, so the name has to be one the gateway knows, and a
 * check that needs "this page" must also compare it with the Origin.
 */
export function viaLocalProxy(headers: IncomingHttpHeaders, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!forwardedFromThisMachine(headers, env)) return false;
  if (!String(headers["x-forwarded-for"] ?? "").trim()) return false;
  const via = headers["x-forwarded-host"];
  if (via === undefined) return false;
  return String(via)
    .split(",")
    .every((name) => localName(name, env));
}
