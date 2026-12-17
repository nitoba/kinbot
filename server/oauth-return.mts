// Where a sign-in returns to (issue #72, "Phone sign-in"). A sign-in that starts on a phone has to come back to an address the
// phone can open: the Tailscale or Cloudflare origin the person is on, never `localhost` (which on a phone is the phone).
//
// The address is the page's own `Host`, and it is trusted only when it is one of the origins this Kinbot is configured to be reached on
// (Tailscale, a Tailscale Service, a Cloudflare tunnel, APP_URL, ALLOWED_ORIGINS). A `Host` is something the client writes, so a request
// that names anything else gets no return address at all, and the sign-in does not start: a code is never sent to an address Kinbot
// was not set up to answer on. `X-Forwarded-Host` and `Forwarded` are never read: a proxy on this computer or a client can write them.
import type { IncomingHttpHeaders } from "node:http";

export type ReturnVia =
  "tailscale" | "tailscale-service" | "cloudflare" | "app-url" | "allowed-origin" | "this-computer";
export type ReturnCandidate = { origin: string; via: ReturnVia };

/** What the remote-access status says about the ways in, reduced to the parts this reads. */
export type AccessFacts = {
  tailscale?: { url?: string | null; serving?: boolean; service?: { url?: string | null; serving?: boolean } };
  tunnel?: { url?: string | null };
};

/** An `https` origin with no credentials, path or query, or null. Plain `http` is never a return address for another device. */
export function httpsOrigin(text: unknown): string | null {
  if (typeof text !== "string") return null;
  const url = URL.parse(text.trim());
  return url && url.protocol === "https:" && !url.username && !url.password ? url.origin : null;
}

/** The origins this Kinbot is set up to be reached on from outside this computer, each with the way in it belongs to. */
export function configuredReturnOrigins({
  access,
  appUrl = "",
  allowedOrigins = [],
  landingOnly = false,
}: {
  access?: AccessFacts | null;
  appUrl?: string;
  allowedOrigins?: Iterable<string>;
  /** The public port serves only the landing page: the Cloudflare link and APP_URL don't reach the app. */
  landingOnly?: boolean;
}): ReturnCandidate[] {
  const found: ReturnCandidate[] = [];
  const add = (origin: string | null, via: ReturnVia) => {
    if (origin && !found.some((entry) => entry.origin === origin)) found.push({ origin, via });
  };
  const tailscale = access?.tailscale;
  // A route Tailscale isn't serving (the listener is down) answers nobody, so it is not somewhere to come back to.
  if (tailscale?.serving !== false) add(httpsOrigin(tailscale?.url), "tailscale");
  if (tailscale?.service?.serving) add(httpsOrigin(tailscale.service.url), "tailscale-service");
  if (!landingOnly) {
    add(httpsOrigin(access?.tunnel?.url), "cloudflare");
    add(httpsOrigin(appUrl), "app-url");
    for (const origin of allowedOrigins) add(httpsOrigin(origin), "allowed-origin");
  }
  return found;
}

export type ReturnAddress =
  /** The request came from this computer: the sign-in T3 offers there (a localhost return page) already works. */
  | { kind: "local" }
  | { kind: "remote"; origin: string; host: string; via: ReturnVia }
  /** No address to come back to: nothing is configured, or the page was opened on an address that isn't one of the configured ones. */
  | { kind: "none"; reason: "no-remote-access" | "unlisted-address" };

/** The `Host` a request carries, lowercased, or null when it carries none or several. */
function hostOf(headers: IncomingHttpHeaders): string | null {
  const host = headers.host;
  return typeof host === "string" && host && !/[\s,/\\@]/.test(host) ? host.toLowerCase() : null;
}

/**
 * Where a sign-in the person starts on this request comes back to. `isRemote` says whether the request came from beyond this computer
 * (the gateway's own check, which counts a tunnel's headers and the Tailscale listener). A remote request gets the configured origin
 * whose host is the one it asked for, or `none`.
 */
export function returnAddressFor(
  req: { headers: IncomingHttpHeaders },
  { configured, isRemote }: { configured: readonly ReturnCandidate[]; isRemote: boolean },
): ReturnAddress {
  if (!isRemote) return { kind: "local" };
  if (!configured.length) return { kind: "none", reason: "no-remote-access" };
  const host = hostOf(req.headers);
  // The page's own address is https on every way in; the origin is built from the host alone, so a scheme or port in a header can't change it.
  const asked = host ? URL.parse(`https://${host}`) : null;
  if (!asked || asked.username || asked.password || asked.pathname !== "/" || asked.search || asked.hash)
    return { kind: "none", reason: "unlisted-address" };
  const match = configured.find((entry) => entry.origin === asked.origin);
  return match
    ? { kind: "remote", origin: match.origin, host: new URL(match.origin).host, via: match.via }
    : { kind: "none", reason: "unlisted-address" };
}

/** The path the authorization server sends the browser back to. */
export const CALLBACK_PATH = "/oauth/callback";
/** The redirect address for an origin the checks above accepted. */
export const callbackUrl = (origin: string) => origin + CALLBACK_PATH;

/** "Tailscale", "Cloudflare": the way in, for the sheet's one line under the steps. */
export const VIA_LABEL: Record<ReturnVia, string> = {
  tailscale: "Tailscale",
  "tailscale-service": "Tailscale",
  cloudflare: "Cloudflare",
  "app-url": "your address",
  "allowed-origin": "your address",
  "this-computer": "this computer",
};

/**
 * The return origin for a sign-in started on this computer: the gateway's own port on the IPv4 loopback (RFC 8252 §7.3), built from what
 * the gateway listens on, never from a header. Only the browser on this computer can open it, which is the only one that asked.
 */
export const loopbackReturnOrigin = (port: number) =>
  Number.isInteger(port) && port > 0 && port < 65_536 ? `http://127.0.0.1:${port}` : null;
