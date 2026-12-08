// fork: does an address ask for an OAuth sign-in (issue #82, part 2, "Connect"): the MCP authorization discovery, followed against a fake
// server on 127.0.0.1 only. Nothing here reaches a real MCP server or authorization server.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createMcpImportRoutes } from "./fork-mcp-import-routes.mts";
import { startFakeOAuthMcp, type FakeOAuthOptions } from "./fork-fake-oauth-mcp.mts";
import {
  authorizationServerCandidates,
  challengeParams,
  isPrivateAddress,
  probeOAuth,
  resourceMetadataCandidates,
} from "./fork-mcp-oauth-probe.mts";

async function fake(t: TestContext, options: FakeOAuthOptions = {}) {
  const server = await startFakeOAuthMcp(options);
  t.after(() => server.close());
  return server;
}

test("a 401 that names its resource metadata and an authorization server that takes dynamic registration is OAuth", async (t) => {
  const server = await fake(t);
  assert.deepEqual(await probeOAuth(server.url), {
    status: "oauth",
    registration: "dynamic",
    authorizationServer: server.origin,
    scopes: ["read", "write"],
  });
  const touched = server.requests.map((request) => `${request.method} ${request.path}`);
  assert.deepEqual(touched, [
    "POST /mcp",
    "GET /.well-known/oauth-protected-resource/mcp",
    "GET /.well-known/oauth-authorization-server",
  ]);
  for (const request of server.requests) {
    assert.equal(request.headers.authorization, undefined, "no credentials");
    assert.equal(request.headers.cookie, undefined);
  }
});

test("without the header the well-known addresses are tried, the path-aware one first", async (t) => {
  const server = await fake(t, { header: false });
  const result = await probeOAuth(server.url);
  assert.equal(result.status, "oauth");
  assert.deepEqual(server.requests.map((request) => request.path).slice(0, 2), [
    "/mcp",
    "/.well-known/oauth-protected-resource/mcp",
  ]);
  assert.deepEqual(resourceMetadataCandidates(new URL("https://x.test/public/mcp")).map(String), [
    "https://x.test/.well-known/oauth-protected-resource/public/mcp",
    "https://x.test/.well-known/oauth-protected-resource",
  ]);
  assert.deepEqual(resourceMetadataCandidates(new URL("https://x.test/")).map(String), [
    "https://x.test/.well-known/oauth-protected-resource",
  ]);
});

test("an issuer with a path is looked up in the spec's order, and its issuer must be the one asked for", async (t) => {
  assert.deepEqual(authorizationServerCandidates(new URL("https://auth.example/tenant1")).map(String), [
    "https://auth.example/.well-known/oauth-authorization-server/tenant1",
    "https://auth.example/.well-known/openid-configuration/tenant1",
    "https://auth.example/tenant1/.well-known/openid-configuration",
  ]);
  assert.deepEqual(authorizationServerCandidates(new URL("https://auth.example")).map(String), [
    "https://auth.example/.well-known/oauth-authorization-server",
    "https://auth.example/.well-known/openid-configuration",
  ]);
  const pathy = await fake(t, { issuerPath: "/tenant1" });
  assert.equal((await probeOAuth(pathy.url)).status, "oauth");
  const liar = await fake(t, { wrongIssuer: true });
  const result = await probeOAuth(liar.url);
  assert.equal(result.status, "credentials", "metadata for another issuer is not used");
});

test("how the client gets its id: Client ID Metadata Documents, dynamic registration, or one registered by hand", async (t) => {
  for (const registration of ["cimd", "dynamic", "manual"] as const) {
    const server = await fake(t, { registration });
    const result = await probeOAuth(server.url);
    assert.equal(result.status === "oauth" && result.registration, registration);
  }
});

test("an open server, a bare 401, a 403, a redirect, a refusal and a server that never answers", async (t) => {
  assert.deepEqual(await probeOAuth((await fake(t, { mode: "open" })).url), { status: "open" });
  const bare = await probeOAuth((await fake(t, { mode: "bare" })).url);
  assert.equal(bare.status, "credentials");
  assert.match((bare as { reason: string }).reason, /key or token/);
  assert.equal((await probeOAuth((await fake(t, { mode: "forbidden" })).url)).status, "credentials");
  const redirect = await probeOAuth((await fake(t, { mode: "redirect" })).url);
  assert.equal(redirect.status, "unreachable");
  assert.match((redirect as { reason: string }).reason, /another address/);
  const teapot = await probeOAuth((await fake(t, { mode: "teapot" })).url);
  assert.match((teapot as { reason: string }).reason, /418/);
  const slow = await probeOAuth((await fake(t, { mode: "hang" })).url, { timeoutMs: 150 });
  assert.deepEqual(slow, { status: "unreachable", reason: "It didn't answer in time." });
  const closed = await fake(t);
  await closed.close();
  assert.equal((await probeOAuth(closed.url)).status, "unreachable");
  assert.equal((await probeOAuth("not a url")).status, "unreachable");
  assert.equal((await probeOAuth("ftp://x.test/mcp")).status, "unreachable");
  assert.equal((await probeOAuth("https://user:pass@x.test/mcp")).status, "unreachable");
});

test("the header's parameters are read, quoted or not, and only for Bearer", () => {
  assert.deepEqual(challengeParams('Bearer realm="a", resource_metadata="https://x.test/m", scope="read write"'), {
    resourceMetadata: "https://x.test/m",
    scope: "read write",
  });
  assert.deepEqual(challengeParams("Bearer resource_metadata=https://x.test/m"), {
    resourceMetadata: "https://x.test/m",
    scope: undefined,
  });
  assert.deepEqual(challengeParams('Basic realm="a"'), {});
  assert.deepEqual(challengeParams(null), {});
});

const answer = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const publicLookup = async (host: string) =>
  host === "mcp.example.test" ? ["93.184.216.34"] : host === "evil.example.test" ? ["10.0.0.5"] : ["93.184.216.35"];

test("sign-in details it names must be https and public: a private or loopback address is refused and never fetched", async () => {
  const asked: string[] = [];
  const run = async (metadata: string, authorizationServers: string[]) => {
    asked.length = 0;
    return probeOAuth("https://mcp.example.test/mcp", {
      lookup: publicLookup,
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        asked.push(url);
        if (init?.method === "POST")
          return new Response("", {
            status: 401,
            headers: { "www-authenticate": `Bearer resource_metadata="${metadata}"` },
          });
        if (url.includes("oauth-protected-resource")) return answer({ authorization_servers: authorizationServers });
        return answer({
          issuer: "https://auth.example.test",
          authorization_endpoint: "https://auth.example.test/a",
          registration_endpoint: "https://auth.example.test/r",
        });
      }) as typeof fetch,
    });
  };
  // the metadata address is the cloud's metadata service
  const cloud = await run("http://169.254.169.254/latest/meta-data", []);
  assert.equal(cloud.status, "credentials");
  assert.ok(!asked.some((url) => url.includes("169.254")), "never asked");
  // the metadata is fine but names an authorization server on a private address, by name
  const privateName = await run("https://mcp.example.test/m", ["https://evil.example.test"]);
  assert.equal(privateName.status, "credentials");
  assert.ok(
    !asked.some((url) => url.includes("evil.example.test")),
    "a name that resolves to a private address is never asked",
  );
  // loopback by number, and plain http
  assert.equal((await run("https://mcp.example.test/m", ["https://127.0.0.1"])).status, "credentials");
  assert.equal((await run("https://mcp.example.test/m", ["http://auth.example.test"])).status, "credentials");
  // a public https server works
  const fine = await run("https://mcp.example.test/m", ["https://auth.example.test"]);
  assert.deepEqual(fine, {
    status: "oauth",
    registration: "dynamic",
    authorizationServer: "https://auth.example.test",
    scopes: [],
  });
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fe80::1",
    "fd00::1",
    "::ffff:10.0.0.1",
  ])
    assert.equal(isPrivateAddress(address), true, address);
  for (const address of ["93.184.216.34", "8.8.8.8", "2606:2800:220:1:248:1893:25c8:1946"])
    assert.equal(isPrivateAddress(address), false, address);
});

test("a server on this computer may only name sign-in addresses on this computer", async (t) => {
  const server = await fake(t, { authorizationServer: "https://auth.example.test" });
  const result = await probeOAuth(server.url, { lookup: async () => ["93.184.216.34"] });
  assert.equal(result.status, "credentials");
  assert.match((result as { reason: string }).reason, /on this computer/);
});

test("the route probes one address for the app's own origin only", async (t) => {
  const seen: unknown[] = [];
  let origin = true;
  const routes = createMcpImportRoutes({
    context: () => ({ home: "/nonexistent" }),
    existing: async () => ({}),
    save: async () => ({}),
    probe: async (url) => (seen.push(url), { status: "open" }),
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return JSON.parse(text || "{}");
    },
    requireJson: () => {},
    checkOrigin: () => origin,
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
  const call = (body: unknown) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp/probe`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const ok = await call({ url: "https://x.test/mcp" });
  assert.deepEqual([ok.status, await ok.json()], [200, { status: "open" }]);
  assert.deepEqual(seen, ["https://x.test/mcp"]);
  assert.equal((await call({ nourl: 1 })).status, 400);
  origin = false;
  assert.equal((await call({ url: "https://x.test/mcp" })).status, 403);
  assert.equal(seen.length, 1, "a foreign origin makes no request");
});
