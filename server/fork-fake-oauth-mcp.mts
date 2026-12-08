// fork: a fake MCP server that asks for an OAuth sign-in, on 127.0.0.1 only, for the tests and the fixture (issue #82, part 2, "Connect").
// It speaks just enough of the MCP authorization discovery for the probe to follow: an unauthenticated POST answers 401 with a
// `WWW-Authenticate` that names (or doesn't name) its resource metadata, the resource metadata names an authorization server, and the
// authorization server's metadata says how a client gets its id. Nothing else of OAuth is served; nothing leaves this machine.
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
};

export async function startFakeOAuthMcp(options: FakeOAuthOptions = {}) {
  const { mode = "oauth", registration = "dynamic", header = true, issuerPath = "", wrongIssuer = false } = options;
  const requests: { method: string; path: string; headers: http.IncomingHttpHeaders }[] = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method ?? "", path: req.url ?? "", headers: req.headers });
    req.resume();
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
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        ...(registration === "dynamic" ? { registration_endpoint: `${origin}/register` } : {}),
        ...(registration === "cimd" ? { client_id_metadata_document_supported: true } : {}),
      });
    json(404, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    origin,
    url: `${origin}/mcp`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
