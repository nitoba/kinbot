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
// The probe sends no credentials, follows no redirect, reads at most 256 KB per answer and waits at most 8 s. It goes to the address the
// person typed and, to follow the spec, to the sign-in details that address names: those must be https and public (never a private,
// loopback or link-local address), unless the typed address is itself a loopback one (a server being developed here), in which case
// only loopback addresses are allowed. Not guarded: a name that answers publicly now and privately a moment later (DNS rebinding).
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";

export type Registration = "cimd" | "dynamic" | "manual";
export type Probe =
  | { status: "open" }
  | { status: "oauth"; registration: Registration; authorizationServer: string; scopes: string[] }
  | { status: "credentials"; reason: string }
  | { status: "unreachable"; reason: string };

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 256 * 1024;

const INITIALIZE = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "kinbot", version: "1" } },
});

type Lookup = (host: string) => Promise<string[]>;
const defaultLookup: Lookup = async (host) => (await dnsLookup(host, { all: true })).map((entry) => entry.address);

/** Loopback, private, link-local, unique-local, carrier-grade NAT, unspecified and multicast: addresses a public service has no business at. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }
  if (net.isIPv6(ip)) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
    if (mapped) return isPrivateAddress(mapped[1]!);
    return ip === "::" || ip === "::1" || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip) || ip.startsWith("ff");
  }
  return false;
}
const isLoopbackAddress = (address: string) => {
  const ip = address.replace(/^\[|\]$/g, "").toLowerCase();
  return net.isIPv4(ip) ? ip.startsWith("127.") : ip === "::1" || ip === "::ffff:127.0.0.1";
};

class Refused extends Error {}

type Options = { fetch?: typeof fetch; lookup?: Lookup; timeoutMs?: number };

/** Whether a discovered address may be fetched, given where the person's own address is. Throws `Refused` with the reason. */
async function allow(target: string, anchorLoopback: boolean, lookup: Lookup): Promise<URL> {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new Refused("A sign-in address it named isn't an address.");
  }
  if (url.username || url.password) throw new Refused("A sign-in address it named has a password in it.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(host) ? [host] : await lookup(host).catch(() => []);
  if (addresses.length === 0) throw new Refused(`Kinbot couldn't find ${host}.`);
  if (anchorLoopback) {
    if (!addresses.every(isLoopbackAddress) || !/^https?:$/.test(url.protocol))
      throw new Refused("A server on this computer may only name sign-in addresses on this computer.");
    return url;
  }
  if (url.protocol !== "https:") throw new Refused("A sign-in address it named isn't https.");
  if (addresses.some(isPrivateAddress))
    throw new Refused("A sign-in address it named points inside a private network.");
  return url;
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {});
      throw new Refused("A sign-in document it named is too big.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function getJson(
  target: URL,
  anchorLoopback: boolean,
  { fetch: doFetch = fetch, lookup = defaultLookup, timeoutMs = TIMEOUT_MS }: Options,
) {
  const url = await allow(target.href, anchorLoopback, lookup);
  const response = await doFetch(url, {
    method: "GET",
    redirect: "manual",
    headers: { accept: "application/json" },
    credentials: "omit",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(await readLimited(response));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch (error) {
    if (error instanceof Refused) throw error;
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
  const { fetch: doFetch = fetch, lookup = defaultLookup, timeoutMs = TIMEOUT_MS } = options;
  const anchorHost = endpoint.hostname.replace(/^\[|\]$/g, "");
  const anchorLoopback = net.isIP(anchorHost) ? isLoopbackAddress(anchorHost) : anchorHost === "localhost";

  let response: Response;
  try {
    response = await doFetch(endpoint, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: INITIALIZE,
      credentials: "omit",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { status: "unreachable", reason: timedOut ? "It didn't answer in time." : "Kinbot couldn't reach it." };
  }
  await response.body?.cancel().catch(() => {});
  if (response.status >= 300 && response.status < 400)
    return { status: "unreachable", reason: "It sends you to another address. Use the address it ends on." };
  if (response.ok) return { status: "open" };
  if (response.status !== 401)
    return response.status === 403
      ? {
          status: "credentials",
          reason: "It refused without asking for a sign-in: it likely wants a key or token as a header.",
        }
      : { status: "unreachable", reason: `It answered ${response.status}, which isn't how an MCP server answers.` };

  const { resourceMetadata, scope } = challengeParams(response.headers.get("www-authenticate"));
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
      resource = await getJson(candidate, anchorLoopback, { fetch: doFetch, lookup, timeoutMs });
      if (resource && Array.isArray(resource.authorization_servers) && sameResource(resource.resource, endpoint)) break;
      resource = null;
    }
    if (!resource) return noDetails;
    const servers = (resource.authorization_servers as unknown[]).filter(
      (entry): entry is string => typeof entry === "string",
    );

    // Authorization Server Metadata, for the first authorization server whose metadata is valid.
    for (const server of servers) {
      let issuer: URL;
      try {
        issuer = new URL(server);
      } catch {
        continue;
      }
      for (const candidate of authorizationServerCandidates(issuer)) {
        const metadata = await getJson(candidate, anchorLoopback, { fetch: doFetch, lookup, timeoutMs });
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
        const wanted = scope ? scope.split(/\s+/).filter(Boolean) : advertised;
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
    return { status: "credentials", reason: "It asks you to sign in, but Kinbot couldn't read how." };
  }
}
