// fork: a fake MCP server that asks for an OAuth sign-in, on 127.0.0.1 only, for the tests and the fixture (issue #82, part 2, "Connect").
// It speaks just enough of the MCP authorization discovery for the probe to follow: an unauthenticated POST answers 401 with a
// `WWW-Authenticate` that names (or doesn't name) its resource metadata, the resource metadata names an authorization server, and the
// authorization server's metadata says how a client gets its id. Nothing else of OAuth is served; nothing leaves this machine.
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

export type FakeOAuthOptions = {
  /** `oauth` asks for a sign-in; `open` answers `initialize`; `bare` answers 401 with no sign-in details; `forbidden` 403; `redirect` 302; `hang` never answers. */
  mode?: "oauth" | "open" | "bare" | "forbidden" | "redirect" | "hang" | "teapot";
  /** How a client gets its id: advertised in the authorization server's metadata. */
  registration?: "dynamic" | "cimd" | "manual";
  /** Name the resource metadata in the 401's header; otherwise it is found at the well-known address. */
  header?: boolean;
  /** The authorization server's issuer has this path (`/tenant1`), so the metadata is found at the path-aware addresses. */
  issuerPath?: string;
  /** The authorization server's metadata names another issuer than the one it was fetched for. */
  wrongIssuer?: boolean;
  /** Names this address as the authorization server instead of its own (for the guard against private addresses). */
  authorizationServer?: string;
  /** Names this address as the resource metadata in the header. */
  metadataAddress?: string;
  /** Issue #72: the registration endpoint refuses every redirect address (an authorization server that only takes its own). */
  rejectRegistration?: boolean;
  /** Issue #72: the sign-in page's address in the metadata, for a screenshot that should read "Google". Kinbot never asks it (the browser does). */
  authorizationEndpoint?: string;
  /** Issue #72: the metadata says answers carry `iss` (RFC 9207), and the consent screen adds it. */
  issParameter?: boolean;
  /** Issue #72: no refresh token comes with the access token. */
  noRefreshToken?: boolean;
  /** Issue #72: the token endpoint answers a code trade / a refresh this many ms late (read per request, so a test may change it). */
  tokenDelayMs?: number;
  refreshDelayMs?: number;
  /** Issue #72: access tokens last this many seconds (default 3600). */
  expiresIn?: number;
  /** Issue #72: a refresh token is refused (`invalid_grant`), as after the person revoked access. */
  refuseRefresh?: boolean;
};

export async function startFakeOAuthMcp(options: FakeOAuthOptions = {}) {
  const { mode = "oauth", registration = "dynamic", header = true, issuerPath = "", wrongIssuer = false } = options;
  const requests: { method: string; path: string; headers: http.IncomingHttpHeaders }[] = [];
  // Issue #72: what a sign-in done by Kinbot leaves here, for the tests to look at.
  const registrations: { client_id: string; redirect_uris: string[]; body: Record<string, unknown> }[] = [];
  const grants: { grant: string; client_id: string; resource: string | null; redirect_uri: string | null }[] = [];
  const codes = new Map<string, { challenge: string; redirectUri: string; clientId: string }>();
  const refreshTokens = new Set<string>();
  let issued = 0;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => respond(req, res, Buffer.concat(chunks).toString("utf8")));
  });
  const respond = (req: http.IncomingMessage, res: http.ServerResponse, text: string) => {
    requests.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const path = (req.url ?? "").split("?")[0];
    if (path === "/mcp" && req.method === "POST") {
      if (mode === "hang") return;
      if (mode === "open")
        return json(200, {
          jsonrpc: "2.0",
          id: 1,
          result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake", version: "1" } },
        });
      if (mode === "redirect") return (res.writeHead(302, { location: `${origin}/elsewhere` }), res.end());
      if (mode === "forbidden") return json(403, { error: "no" });
      if (mode === "teapot") return json(418, { error: "tea" });
      if (mode === "bare") return (res.writeHead(401, { "www-authenticate": 'Bearer realm="fake"' }), res.end());
      res.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": header
          ? `Bearer resource_metadata="${options.metadataAddress ?? `${origin}/.well-known/oauth-protected-resource/mcp`}", scope="read write"`
          : "Bearer",
      });
      return res.end("{}");
    }
    if (mode !== "oauth") return json(404, {});
    if (path === "/.well-known/oauth-protected-resource/mcp" || path === "/.well-known/oauth-protected-resource")
      return json(200, {
        resource: `${origin}/mcp`,
        authorization_servers: [options.authorizationServer ?? `${origin}${issuerPath}`],
        scopes_supported: ["read", "write"],
      });
    const metadataPath = issuerPath
      ? [
          `/.well-known/oauth-authorization-server${issuerPath}`,
          `/.well-known/openid-configuration${issuerPath}`,
          `${issuerPath}/.well-known/openid-configuration`,
        ]
      : ["/.well-known/oauth-authorization-server", "/.well-known/openid-configuration"];
    if (metadataPath.includes(path))
      return json(200, {
        issuer: wrongIssuer ? "https://honest.example" : `${origin}${issuerPath}`,
        authorization_endpoint: options.authorizationEndpoint ?? `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        ...(options.issParameter ? { authorization_response_iss_parameter_supported: true } : {}),
        ...(registration === "dynamic" ? { registration_endpoint: `${origin}/register` } : {}),
        ...(registration === "cimd" ? { client_id_metadata_document_supported: true } : {}),
      });
    if (path === "/register" && req.method === "POST") {
      if (options.rejectRegistration) return json(400, { error: "invalid_redirect_uri" });
      const body = JSON.parse(text || "{}") as Record<string, unknown>;
      const client_id = `fake-client-${registrations.length + 1}`;
      registrations.push({
        client_id,
        redirect_uris: Array.isArray(body.redirect_uris) ? body.redirect_uris.map(String) : [],
        body,
      });
      return json(201, { client_id, redirect_uris: body.redirect_uris, token_endpoint_auth_method: "none" });
    }
    // A consent screen that approves at once, or refuses with `?deny=1`: it sends the browser to the redirect address it was given.
    if (path === "/authorize" && req.method === "GET") {
      const query = new URL(req.url ?? "", origin).searchParams;
      const client = registrations.find((entry) => entry.client_id === query.get("client_id"));
      const redirectUri = query.get("redirect_uri") ?? "";
      if (!client || !client.redirect_uris.includes(redirectUri)) {
        res.writeHead(400, { "content-type": "text/plain" });
        return res.end("redirect_uri does not match the registered one");
      }
      const back = new URL(redirectUri);
      if (query.get("state")) back.searchParams.set("state", query.get("state")!);
      if (options.issParameter) back.searchParams.set("iss", `${origin}${issuerPath}`);
      if (query.get("deny") === "1") back.searchParams.set("error", "access_denied");
      else {
        const code = randomBytes(12).toString("hex");
        codes.set(code, { challenge: query.get("code_challenge") ?? "", redirectUri, clientId: client.client_id });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { location: back.href });
      return res.end();
    }
    if (path === "/token" && req.method === "POST") {
      const form = new URLSearchParams(text);
      const grant = form.get("grant_type") ?? "";
      const reply = () => {
        const access_token = `fake-access-${++issued}`;
        const refresh_token = `fake-refresh-${issued}`;
        refreshTokens.add(refresh_token);
        return json(200, {
          access_token,
          token_type: "Bearer",
          expires_in: options.expiresIn ?? 3600,
          ...(options.noRefreshToken ? {} : { refresh_token }),
        });
      };
      grants.push({
        grant,
        client_id: form.get("client_id") ?? "",
        resource: form.get("resource"),
        redirect_uri: form.get("redirect_uri"),
      });
      const handle = () => {
        if (grant === "authorization_code") {
          const entry = codes.get(form.get("code") ?? "");
          codes.delete(form.get("code") ?? "");
          const verifier = form.get("code_verifier") ?? "";
          const proof = createHash("sha256").update(verifier).digest("base64url");
          if (
            !entry ||
            entry.redirectUri !== form.get("redirect_uri") ||
            entry.clientId !== form.get("client_id") ||
            proof !== entry.challenge
          )
            return json(400, { error: "invalid_grant" });
          return reply();
        }
        if (grant === "refresh_token") {
          const token = form.get("refresh_token") ?? "";
          if (options.refuseRefresh || !refreshTokens.has(token)) return json(400, { error: "invalid_grant" });
          refreshTokens.delete(token);
          return reply();
        }
        return json(400, { error: "unsupported_grant_type" });
      };
      const delay = grant === "refresh_token" ? options.refreshDelayMs : options.tokenDelayMs;
      return delay ? void setTimeout(handle, delay) : handle();
    }
    json(404, {});
  };
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    url: `${origin}/mcp`,
    requests,
    registrations,
    grants,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
