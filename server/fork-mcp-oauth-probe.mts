// fork: does an MCP server's address ask for an OAuth sign-in? (issue #82, part 2, "Connect" in the add dialog). Followed from the MCP
// authorization spec, version 2026-07-28 (modelcontextprotocol.io/specification/2026-07-28/basic/authorization, read 2026-12-09):
//   1. An unauthenticated MCP request (`initialize`, POST). 200 answers: no sign-in. 401: look for the sign-in details.
//   2. Protected Resource Metadata (RFC 9728): the `resource_metadata` URL in the 401's `WWW-Authenticate: Bearer …`, else
//      `/.well-known/oauth-protected-resource<path of the MCP endpoint>`, else `/.well-known/oauth-protected-resource`. It must
//      list `authorization_servers`.
//   3. Authorization Server Metadata, in the spec's order: for an issuer with a path, `/.well-known/oauth-authorization-server<path>`,
//      `/.well-known/openid-configuration<path>`, `<issuer>/.well-known/openid-configuration`; without a path, the first two at the
//      root. The document's `issuer` must be the one the address was built from, or it is not used.
//   4. How the client gets its id: `client_id_metadata_document_supported` (Client ID Metadata Documents), else `registration_endpoint`
//      (Dynamic Client Registration, deprecated since 2026-07-28 but still the common one), else the person must bring one
//      registered on the platform (pre-registration): the one case where the add dialog asks for a Client ID.
// What it sends and where. No credentials, no redirect followed, at most 256 KB per answer, 8 s per request and 20 s in all, and at most
// 3 authorization servers. Every request goes to an address resolved HERE, checked, and then connected to by that very IP (the Host
// header and the TLS server name stay the host's), so a name that answers publicly for the check and privately for the connection
// (DNS rebinding) never gets a connection. The address the person typed may be on the local network or this computer, but never
// link-local, cloud metadata or the unspecified address. The sign-in details that address names must be https and public (every
// IPv6 spelling of a private IPv4 included, `shared/fork-ip-address.mts`), unless the typed address is on this computer: then only
// addresses on this computer are allowed.
import http from "node:http";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import {
  isLinkLocalOrMetadata,
  isLoopbackAddress,
  isMetadataHost,
  isPublicAddress,
} from "../shared/fork-ip-address.mts";

export type Registration = "cimd" | "dynamic" | "manual";
export type Probe =
  | { status: "open" }
  | { status: "oauth"; registration: Registration; authorizationServer: string; scopes: string[] }
  | { status: "credentials"; reason: string }
  | { status: "unreachable"; reason: string };

const TIMEOUT_MS = 8_000;
const DEADLINE_MS = 20_000;
const MAX_BYTES = 256 * 1024;
const MAX_AUTHORIZATION_SERVERS = 3;
const MAX_SCOPE_CHARS = 100;

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kinbot", version: "1" } },
});

type Lookup = (host: string) => Promise<string[]>;
const defaultLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((entry) => entry.address);

/** Loopback, private, link-local, unique-local, carrier-grade NAT, unspecified and multicast: addresses a public service has no business at. */
export const isPrivateAddress = (address: string) => !isPublicAddress(address);

class Refused extends Error {}

/** One answer, already read (up to the cap). */
export type Reply = { status: number; headers: Record<string, string | undefined>; body: Buffer; tooBig: boolean };
/** Sends a request to `address` (an IP the caller validated), keeping the URL's host for Host and TLS. A test gives its own. */
export type Transport = (request: {
  url: URL;
  address: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}) => Promise<Reply>;

const nodeTransport: Transport = ({ url, address, method, headers, body, signal }) =>
  new Promise((resolve, reject) => {
    const secure = url.protocol === "https:";
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const request = (secure ? https : http).request(
      {
        host: address,
        port: url.port || (secure ? 443 : 80),
        method,
        path: url.pathname + url.search,
        headers: { ...headers, host: url.host },
        ...(secure && !net.isIP(host) ? { servername: host } : {}),
      },
      (response) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let tooBig = false;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            tooBig = true;
            request.destroy();
            resolve({
              status: response.statusCode ?? 0,
              headers: lowered(response.headers),
              body: Buffer.alloc(0),
              tooBig,
            });
            return;
          }
          chunks.push(chunk);
        });
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: lowered(response.headers),
            body: Buffer.concat(chunks),
            tooBig,
          }),
        );
        response.on("error", reject);
      },
    );
    const abort = () => request.destroy(new Error("aborted"));
    if (signal.aborted) return abort();
    signal.addEventListener("abort", abort, { once: true });
    request.on("error", reject);
    request.on("close", () => signal.removeEventListener("abort", abort));
    if (body !== undefined) request.write(body);
    request.end();
  });

const lowered = (headers: http.IncomingHttpHeaders) =>
  Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), Array.isArray(value) ? value.join(", ") : value]),
  );

type Options = {
  transport?: Transport;
  lookup?: Lookup;
  /** Per request. */
  timeoutMs?: number;
  /** For the whole probe. */
  deadlineMs?: number;
  /** Told, just before an `oauth` answer, what the sign-in needs beyond it (issue #72: Kinbot's own sign-in from the phone). */
  onDetails?: (details: OAuthDetails) => void;
};

/** What a sign-in done by Kinbot itself needs, read from the same documents the probe followed. */
export type OAuthDetails = {
  /** The MCP endpoint, which is the `resource` the token is for. */
  resource: string;
  issuer: string;
  /** The `issuer` the metadata itself names (RFC 9207 compares a sign-in's `iss` with it). */
  issuerId: string;
  /** The authorization server says every sign-in answer carries `iss` (`authorization_response_iss_parameter_supported`). */
  issParameterSupported: boolean;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  registrationEndpoint: string | null;
  scopes: string[];
  /** The typed address is on this computer, so its sign-in details may only name addresses on this computer. */
  loopbackOnly: boolean;
};

/**
 * Asks an address the probe's way (a discovered address, resolved here, checked and connected to by that IP) for the requests a sign-in
 * makes after discovery: registering the client, trading the code. Nothing here follows a redirect.
 */
export function createDiscoveredClient({
  transport = nodeTransport,
  lookup = defaultLookup,
  timeoutMs = TIMEOUT_MS,
  loopbackOnly,
}: Pick<Options, "transport" | "lookup" | "timeoutMs"> & { loopbackOnly: boolean }) {
  return async function request(
    target: string,
    method: "GET" | "POST",
    headers: Record<string, string>,
    body?: string,
  ): Promise<Reply> {
    const url = URL.parse(target);
    if (!url || url.username || url.password) throw new Refused("A sign-in address it named isn't usable.");
    const signal = AbortSignal.timeout(timeoutMs);
    const { address } = await resolved(url, { kind: "discovered", loopbackOnly }, lookup, signal);
    return transport({ url, address, method, headers, ...(body === undefined ? {} : { body }), signal });
  };
}
export type DiscoveredClient = ReturnType<typeof createDiscoveredClient>;

/** `probeOAuth`, keeping the details of an `oauth` answer. */
export async function discoverOAuth(
  address: unknown,
  options: Omit<Options, "onDetails"> = {},
): Promise<{ probe: Probe; details: OAuthDetails | null }> {
  let details: OAuthDetails | null = null;
  const probe = await probeOAuth(address, {
    ...options,
    onDetails: (found) => {
      details = found;
    },
  });
  return { probe, details };
}

type Policy = { kind: "typed" } | { kind: "discovered"; loopbackOnly: boolean };

/** Lets a promise end early with the signal (a lookup that never answers must not outlive the deadline). */
function until<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("aborted"));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("aborted"));
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => (signal.removeEventListener("abort", abort), resolve(value)),
      (error) => (signal.removeEventListener("abort", abort), reject(error)),
    );
  });
}

/** Resolves a URL's host once and checks every address against the policy; returns the address to connect to. Throws `Refused`. */
async function resolved(
  url: URL,
  policy: Policy,
  lookup: Lookup,
  signal: AbortSignal,
): Promise<{ address: string; all: string[] }> {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (policy.kind === "typed" && isMetadataHost(host)) throw new Refused("Kinbot doesn't ask that kind of address.");
  const all = net.isIP(host)
    ? [host]
    : await until(lookup(host), signal).catch((error) => {
        if (signal.aborted) throw error;
        return [] as string[];
      });
  if (all.length === 0) throw new Refused("Kinbot couldn't find that address.");
  if (policy.kind === "typed") {
    if (all.some(isLinkLocalOrMetadata)) throw new Refused("Kinbot doesn't ask that kind of address.");
  } else if (policy.loopbackOnly) {
    if (!all.every(isLoopbackAddress) || !/^https?:$/.test(url.protocol))
      throw new Refused("A server on this computer may only name sign-in addresses on this computer.");
  } else {
    if (url.protocol !== "https:") throw new Refused("A sign-in address it named isn't https.");
    if (!all.every(isPublicAddress)) throw new Refused("A sign-in address it named points inside a private network.");
  }
  return { address: all[0]!, all };
}

type Send = (
  url: URL,
  method: "GET" | "POST",
  policy: Policy,
  headers: Record<string, string>,
  body?: string,
  /** An address already resolved and checked for this very request: it is not looked up again. */
  pinned?: string,
) => Promise<Reply>;

async function getJson(send: Send, target: URL, loopbackOnly: boolean) {
  if (target.username || target.password) throw new Refused("A sign-in address it named has a password in it.");
  const reply = await send(target, "GET", { kind: "discovered", loopbackOnly }, { accept: "application/json" });
  if (reply.status < 200 || reply.status >= 300) return null;
  if (reply.tooBig) throw new Refused("A sign-in document it named is too big.");
  try {
    const parsed: unknown = JSON.parse(reply.body.toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** `resource_metadata="…"` and `scope="…"` of a `Bearer` challenge. */
export function challengeParams(header: string | null): { resourceMetadata?: string; scope?: string } {
  if (!header) return {};
  const find = (name: string) => {
    const match = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^\\s,]+))`, "i").exec(header);
    return match ? (match[1] ?? match[2]) : undefined;
  };
  if (!/bearer/i.test(header)) return {};
  return { resourceMetadata: find("resource_metadata"), scope: find("scope") };
}

/** Where the spec says to look for an endpoint's resource metadata, in order. */
export function resourceMetadataCandidates(endpoint: URL): URL[] {
  const path = endpoint.pathname === "/" ? "" : endpoint.pathname.replace(/\/$/, "");
  const root = `${endpoint.origin}/.well-known/oauth-protected-resource`;
  return [...(path ? [new URL(root + path)] : []), new URL(root)];
}

/** The metadata addresses of an authorization server, in the spec's priority order. */
export function authorizationServerCandidates(issuer: URL): URL[] {
  const path = issuer.pathname === "/" ? "" : issuer.pathname.replace(/\/$/, "");
  const origin = issuer.origin;
  return path
    ? [
        new URL(`${origin}/.well-known/oauth-authorization-server${path}`),
        new URL(`${origin}/.well-known/openid-configuration${path}`),
        new URL(`${origin}${path}/.well-known/openid-configuration`),
      ]
    : [
        new URL(`${origin}/.well-known/oauth-authorization-server`),
        new URL(`${origin}/.well-known/openid-configuration`),
      ];
}

const sameIssuer = (a: string, b: URL) => {
  try {
    const left = new URL(a);
    return left.origin === b.origin && left.pathname.replace(/\/$/, "") === b.pathname.replace(/\/$/, "");
  } catch {
    return false;
  }
};
const sameResource = (resource: unknown, endpoint: URL) => {
  if (typeof resource !== "string") return true;
  try {
    const found = new URL(resource);
    return (
      found.origin === endpoint.origin &&
      (found.pathname.replace(/\/$/, "") === "" ||
        found.pathname.replace(/\/$/, "") === endpoint.pathname.replace(/\/$/, ""))
    );
  } catch {
    return false;
  }
};

/** The address the person typed, as an `http(s)` URL without credentials, or null. */
export function parseEndpoint(text: unknown): URL | null {
  if (typeof text !== "string" || text.length > 2048) return null;
  try {
    const url = new URL(text.trim());
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export async function probeOAuth(address: unknown, options: Options = {}): Promise<Probe> {
  const endpoint = parseEndpoint(address);
  if (!endpoint)
    return { status: "unreachable", reason: "That isn't a web address (it starts with http:// or https://)." };
  const {
    transport = nodeTransport,
    lookup = defaultLookup,
    timeoutMs = TIMEOUT_MS,
    deadlineMs = DEADLINE_MS,
  } = options;
  const deadline = AbortSignal.timeout(deadlineMs);
  const send: Send = async (url, method, policy, headers, body, pinned) => {
    const signal = AbortSignal.any([deadline, AbortSignal.timeout(timeoutMs)]);
    const ip = pinned ?? (await resolved(url, policy, lookup, signal)).address;
    return transport({ url, address: ip, method, headers, ...(body === undefined ? {} : { body }), signal });
  };
  const slow: Probe = { status: "unreachable", reason: "It didn't answer in time." };
  const unreachable: Probe = { status: "unreachable", reason: "Couldn't reach it." };

  let reply: Reply;
  let loopbackOnly = false;
  try {
    // Where the typed address is decides what its sign-in details may be: on this computer, only here.
    const first = await resolved(endpoint, { kind: "typed" }, lookup, deadline);
    loopbackOnly = first.all.every(isLoopbackAddress);
    reply = await send(
      endpoint,
      "POST",
      { kind: "typed" },
      { "content-type": "application/json", accept: "application/json, text/event-stream" },
      INITIALIZE,
      first.address,
    );
  } catch (error) {
    if (error instanceof Refused) return { status: "unreachable", reason: error.message };
    return deadline.aborted || (error instanceof Error && /abort/i.test(error.message)) ? slow : unreachable;
  }
  if (reply.status >= 300 && reply.status < 400)
    return { status: "unreachable", reason: "It sends you to another address. Use the address it ends on." };
  if (reply.status >= 200 && reply.status < 300) return { status: "open" };
  if (reply.status !== 401)
    return reply.status === 403
      ? {
          status: "credentials",
          reason: "It refused without asking for a sign-in: it likely wants a key or token as a header.",
        }
      : unreachable;

  const { resourceMetadata, scope } = challengeParams(reply.headers["www-authenticate"] ?? null);
  const noDetails: Probe = {
    status: "credentials",
    reason: "It asks for a key or token but not for a sign-in: add it as a header.",
  };
  try {
    // Protected Resource Metadata: the address the 401 names, else the well-known ones.
    const candidates: URL[] = [];
    if (resourceMetadata) {
      try {
        candidates.push(new URL(resourceMetadata, endpoint));
      } catch {
        // The header's address is not an address: the well-known ones are next.
      }
    }
    candidates.push(...resourceMetadataCandidates(endpoint));
    let resource: Record<string, unknown> | null = null;
    for (const candidate of candidates) {
      resource = await getJson(send, candidate, loopbackOnly);
      if (resource && Array.isArray(resource.authorization_servers) && sameResource(resource.resource, endpoint)) break;
      resource = null;
    }
    if (!resource) return noDetails;
    // However long the list is, only the first few are asked: the work is bounded by what the typed address can make us do.
    const servers = (resource.authorization_servers as unknown[])
      .filter((entry): entry is string => typeof entry === "string")
      .slice(0, MAX_AUTHORIZATION_SERVERS);

    // Authorization Server Metadata, for the first authorization server whose metadata is valid.
    for (const server of servers) {
      let issuer: URL;
      try {
        issuer = new URL(server);
      } catch {
        continue;
      }
      for (const candidate of authorizationServerCandidates(issuer)) {
        const metadata = await getJson(send, candidate, loopbackOnly);
        if (!metadata || typeof metadata.issuer !== "string" || !sameIssuer(metadata.issuer, issuer)) continue;
        if (typeof metadata.authorization_endpoint !== "string" && typeof metadata.token_endpoint !== "string")
          continue;
        const registration: Registration =
          metadata.client_id_metadata_document_supported === true
            ? "cimd"
            : typeof metadata.registration_endpoint === "string"
              ? "dynamic"
              : "manual";
        const advertised = Array.isArray(resource.scopes_supported)
          ? resource.scopes_supported.filter((entry): entry is string => typeof entry === "string")
          : [];
        const wanted = (scope ? scope.split(/\s+/).filter(Boolean) : advertised).map((entry) =>
          entry.slice(0, MAX_SCOPE_CHARS),
        );
        options.onDetails?.({
          resource: endpoint.href,
          issuer: issuer.origin + (issuer.pathname === "/" ? "" : issuer.pathname),
          issuerId: metadata.issuer,
          issParameterSupported: metadata.authorization_response_iss_parameter_supported === true,
          authorizationEndpoint:
            typeof metadata.authorization_endpoint === "string" ? metadata.authorization_endpoint : null,
          tokenEndpoint: typeof metadata.token_endpoint === "string" ? metadata.token_endpoint : null,
          registrationEndpoint:
            typeof metadata.registration_endpoint === "string" ? metadata.registration_endpoint : null,
          scopes: wanted.slice(0, 20),
          loopbackOnly,
        });
        return {
          status: "oauth",
          registration,
          authorizationServer: issuer.origin + (issuer.pathname === "/" ? "" : issuer.pathname),
          scopes: wanted.slice(0, 20),
        };
      }
    }
    return {
      status: "credentials",
      reason: "It asks you to sign in, but Kinbot couldn't read how from its sign-in server.",
    };
  } catch (error) {
    if (error instanceof Refused) return { status: "credentials", reason: error.message };
    if (deadline.aborted || (error instanceof Error && /abort/i.test(error.message))) return slow;
    return { status: "credentials", reason: "It asks you to sign in, but Kinbot couldn't read how." };
  }
}
