// Does an address ask for an OAuth sign-in (issue #82, part 2, "Connect"): the MCP authorization discovery, followed against a fake
// server on 127.0.0.1 only. Nothing here reaches a real MCP server or authorization server.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { createMcpImportRoutes } from "./mcp-import-routes.mts";
import { requestIsRemote } from "./providers-routes.mts";
import { startFakeOAuthMcp, type FakeOAuthOptions } from "./fake-oauth-mcp.mts";
import {
  authorizationServerCandidates,
  challengeParams,
  isPrivateAddress,
  probeOAuth,
  resourceMetadataCandidates,
  type Reply,
  type Transport,
} from "./mcp-oauth-probe.mts";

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
  assert.deepEqual(
    teapot,
    { status: "unreachable", reason: "Couldn't reach it." },
    "never the number it answered with",
  );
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

type Seen = { url: string; method: string; address: string };
/** A transport that answers like a public MCP server with sign-in details, and writes down every request it was asked to make. */
const json = (body: unknown): Reply => ({
  status: 200,
  headers: {},
  body: Buffer.from(JSON.stringify(body)),
  tooBig: false,
});
function recording(handler?: (seen: Seen) => Partial<Reply> | null) {
  const seen: Seen[] = [];
  const transport: Transport = async ({ url, method, address }) => {
    const entry = { url: url.href, method, address };
    seen.push(entry);
    const custom = handler?.(entry);
    if (custom) return { status: 200, headers: {}, body: Buffer.alloc(0), tooBig: false, ...custom };
    if (method === "POST")
      return {
        status: 401,
        headers: {
          "www-authenticate":
            'Bearer resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"',
        },
        body: Buffer.alloc(0),
        tooBig: false,
      };
    if (url.pathname.startsWith("/.well-known/oauth-protected-resource"))
      return json({ resource: "https://mcp.example.test/mcp", authorization_servers: ["https://auth.example.test"] });
    return json({
      issuer: "https://auth.example.test",
      authorization_endpoint: "https://auth.example.test/a",
      registration_endpoint: "https://auth.example.test/r",
    });
  };
  return { seen, transport };
}
const publicLookup = async (host: string) =>
  host === "mcp.example.test" ? ["93.184.216.34"] : host === "evil.example.test" ? ["10.0.0.5"] : ["93.184.216.35"];
const protectedResource = (servers: unknown[]) => (seen: Seen) =>
  seen.url.includes("oauth-protected-resource")
    ? {
        body: Buffer.from(JSON.stringify({ resource: "https://mcp.example.test/mcp", authorization_servers: servers })),
      }
    : null;
const withHeader = (header: string, then: (seen: Seen) => Partial<Reply> | null) => (seen: Seen) =>
  seen.method === "POST" ? { status: 401, headers: { "www-authenticate": header } } : then(seen);

const runWith = async (metadata: string, authorizationServers: string[]) => {
  const { seen, transport } = recording(
    withHeader(`Bearer resource_metadata="${metadata}"`, (entry) => {
      if (entry.url.includes("oauth-protected-resource")) return protectedResource(authorizationServers)(entry);
      return null;
    }),
  );
  // the plain default reply for the metadata: only the resource and issuer documents differ
  const result = await probeOAuth("https://mcp.example.test/mcp", { lookup: publicLookup, transport });
  return { result, seen };
};

test("sign-in details it names must be https and public: a private or loopback address is refused and never fetched", async () => {
  // the metadata address is the cloud's metadata service
  const cloud = await runWith("http://169.254.169.254/latest/meta-data", []);
  assert.equal(cloud.result.status, "credentials");
  assert.ok(!cloud.seen.some((entry) => entry.url.includes("169.254")), "never asked");
  // the metadata is fine but names an authorization server on a private address, by name
  const privateName = await runWith("https://mcp.example.test/m", ["https://evil.example.test"]);
  assert.equal(privateName.result.status, "credentials");
  assert.ok(
    !privateName.seen.some((entry) => entry.url.includes("evil.example.test")),
    "a name that resolves to a private address is never asked",
  );
  // loopback by number, and plain http
  assert.equal((await runWith("https://mcp.example.test/m", ["https://127.0.0.1"])).result.status, "credentials");
  assert.equal(
    (await runWith("https://mcp.example.test/m", ["http://auth.example.test"])).result.status,
    "credentials",
  );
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

test("a public https authorization server is asked, at the IP that was checked", async () => {
  const { seen, transport } = recording();
  const result = await probeOAuth("https://mcp.example.test/mcp", { lookup: publicLookup, transport });
  assert.deepEqual(result, {
    status: "oauth",
    registration: "dynamic",
    authorizationServer: "https://auth.example.test",
    scopes: [],
  });
  assert.deepEqual(
    seen.map((entry) => [new URL(entry.url).hostname, entry.address]),
    [
      ["mcp.example.test", "93.184.216.34"],
      ["mcp.example.test", "93.184.216.34"],
      ["auth.example.test", "93.184.216.35"],
    ],
    "each request connects to the address that was validated, never to the name",
  );
});

test("an IPv4 address inside an IPv6 one is judged as that IPv4 address, through the URL parser and the real path", async () => {
  // `new URL` writes the dotted form in hex: the check has to see through that spelling too.
  assert.equal(new URL("https://[::ffff:169.254.169.254]/").hostname, "[::ffff:a9fe:a9fe]");
  for (const server of [
    "https://[::ffff:169.254.169.254]",
    "https://[::ffff:a9fe:a9fe]",
    "https://[::a9fe:a9fe]",
    "https://[64:ff9b::a9fe:a9fe]",
    "https://[64:ff9b::169.254.169.254]",
    "https://[2002:a9fe:a9fe::1]",
    "https://[::ffff:7f00:1]",
    "https://[::ffff:a00:1]",
    "https://[::ffff:c0a8:101]",
    "https://[::ffff:0:a9fe:a9fe]",
  ]) {
    const { seen, transport } = recording((entry) => protectedResource([server])(entry));
    const result = await probeOAuth("https://mcp.example.test/mcp", { lookup: publicLookup, transport });
    assert.equal(result.status, "credentials", server);
    assert.deepEqual(
      seen.map((entry) => new URL(entry.url).hostname).filter((host) => host.startsWith("[")),
      [],
      `${server} is never fetched`,
    );
  }
  // and as the address in the 401's own header
  const { seen, transport } = recording(
    withHeader(
      'Bearer resource_metadata="https://[::ffff:a9fe:a9fe]/.well-known/oauth-protected-resource"',
      () => null,
    ),
  );
  await probeOAuth("https://mcp.example.test/mcp", { lookup: publicLookup, transport });
  assert.ok(!seen.some((entry) => entry.url.includes("[")));
  // a public IPv4 inside an IPv6 spelling is still public
  assert.equal(isPrivateAddress("64:ff9b::5db8:d822"), false);
  assert.equal(isPrivateAddress("::ffff:5db8:d822"), false);
});

test("only the first few authorization servers are asked, however long the list is", async () => {
  const many = Array.from({ length: 1000 }, (_, index) => `https://auth${index}.example.test`);
  // none of them has usable metadata, so every candidate of every asked server is tried
  const { seen, transport } = recording((entry) =>
    entry.url.includes("oauth-protected-resource")
      ? protectedResource(many)(entry)
      : entry.method === "GET"
        ? { status: 404 }
        : null,
  );
  const result = await probeOAuth("https://mcp.example.test/mcp", { lookup: publicLookup, transport });
  assert.equal(result.status, "credentials");
  const hosts = new Set(seen.map((entry) => new URL(entry.url).hostname).filter((host) => host.startsWith("auth")));
  assert.equal(hosts.size, 3);
  assert.ok(seen.length <= 1 + 3 + 3 * 2, `${seen.length} requests`);
});

const hangs: Transport = ({ signal }) =>
  new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
const neverAnswers = () => new Promise<string[]>(() => {});

test("the whole probe has a deadline, however each request behaves", async (t) => {
  // A real request's socket keeps the process alive until the deadline; these fakes have none, and Node 22 ends the file.
  const alive = setInterval(() => {}, 1000);
  t.after(() => clearInterval(alive));
  const transport = hangs;
  const started = Date.now();
  const result = await probeOAuth("https://mcp.example.test/mcp", {
    lookup: publicLookup,
    transport,
    timeoutMs: 60_000,
    deadlineMs: 250,
  });
  assert.deepEqual(result, { status: "unreachable", reason: "It didn't answer in time." });
  assert.ok(Date.now() - started < 3000);
  // a name server that never answers is bound by it too
  const stuck = Date.now();
  const named = await probeOAuth("https://slow.example.test/mcp", {
    lookup: neverAnswers,
    transport,
    timeoutMs: 60_000,
    deadlineMs: 250,
  });
  assert.equal(named.status, "unreachable");
  assert.ok(Date.now() - stuck < 3000);
  // several slow metadata requests share the deadline instead of each getting a fresh one
  let calls = 0;
  const trickle: Transport = async ({ method, signal }) => {
    calls++;
    if (method === "POST") return { status: 401, headers: {}, body: Buffer.alloc(0), tooBig: false };
    await new Promise((resolve) => setTimeout(resolve, 120));
    if (signal.aborted) throw new Error("aborted");
    return { status: 404, headers: {}, body: Buffer.alloc(0), tooBig: false };
  };
  const total = Date.now();
  await probeOAuth("https://mcp.example.test/mcp", {
    lookup: publicLookup,
    transport: trickle,
    timeoutMs: 60_000,
    deadlineMs: 300,
  });
  assert.ok(Date.now() - total < 1500, "stopped by the deadline");
  assert.ok(calls <= 5);
});

test("a name that answers publicly for the check and privately later is only ever connected to at the checked address", async () => {
  const lookups: string[] = [];
  let flip = 0;
  const lookup = async (host: string) => {
    lookups.push(host);
    // the first answer for a name is public, every later one private
    return flip++ % 2 === 0 ? ["93.184.216.40"] : ["10.0.0.9"];
  };
  const { seen, transport } = recording();
  const result = await probeOAuth("https://mcp.example.test/mcp", { lookup, transport });
  // The first lookup (the typed address) was public and was connected to as an IP; the next lookup, for the sign-in details at the same
  // name, said private, so that request was never made. A connection never uses a name for the system to look up again.
  assert.deepEqual(
    seen.map((entry) => [entry.method, entry.address]),
    [["POST", "93.184.216.40"]],
  );
  assert.equal(result.status, "credentials");
  assert.deepEqual(lookups, ["mcp.example.test", "mcp.example.test"].slice(0, lookups.length));
  assert.ok(lookups.length >= 2);
  assert.ok(!seen.some((entry) => entry.address === "10.0.0.9"));
});

test("a typed address that is link-local, cloud metadata or unspecified is refused and never asked; the local network and loopback are not", async () => {
  for (const typed of [
    "http://169.254.169.254/latest",
    "http://169.254.0.1/mcp",
    "http://[fd00:ec2::254]/mcp",
    "http://metadata.google.internal/mcp",
    "http://0.0.0.0/mcp",
    "http://[::]/mcp",
    "http://[::ffff:169.254.169.254]/mcp",
    "http://[fe80::1]/mcp",
    "http://2852039166/mcp",
  ]) {
    const { seen, transport } = recording();
    const result = await probeOAuth(typed, { lookup: publicLookup, transport });
    assert.equal(result.status, "unreachable", typed);
    assert.deepEqual(seen, [], `${typed} is never asked`);
  }
  // a name that resolves to the metadata address is refused too
  const named = recording();
  const sneaky = await probeOAuth("https://mcp.example.test/mcp", {
    lookup: async () => ["169.254.169.254"],
    transport: named.transport,
  });
  assert.equal(sneaky.status, "unreachable");
  assert.deepEqual(named.seen, []);
  for (const typed of ["http://192.168.1.20/mcp", "http://127.0.0.1:8080/mcp", "http://localhost:3000/mcp"]) {
    const { seen, transport } = recording((entry) => (entry.method === "POST" ? { status: 200 } : null));
    const result = await probeOAuth(typed, { lookup: async () => ["127.0.0.1"], transport });
    assert.deepEqual(result, { status: "open" }, typed);
    assert.equal(seen.length, 1);
  }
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

test("a remote device (a tunnel, the tailnet) can't make this computer probe an address", async (t) => {
  const seen: unknown[] = [];
  let tailnet = false;
  const routes = createMcpImportRoutes({
    context: () => ({ home: "/nonexistent" }),
    existing: async () => ({}),
    save: async () => ({}),
    probe: async (url) => (seen.push(url), { status: "open" }),
    // the gateway's own rule: the providers' remote test, or the tailnet
    remote: (req) => requestIsRemote(req) || tailnet,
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
    checkOrigin: () => true,
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => (server.closeAllConnections(), server.close(resolve))));
  const call = (headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/mcp/probe`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ url: "https://x.test/mcp" }),
    });
  assert.equal((await call()).status, 200, "this computer");
  assert.equal(seen.length, 1);
  const tunnelled = await call({ "cf-connecting-ip": "203.0.113.9" });
  assert.equal(tunnelled.status, 403);
  assert.match(((await tunnelled.json()) as { error: string }).error, /only works from this computer/);
  tailnet = true;
  assert.equal((await call()).status, 403, "the tailnet");
  assert.equal(seen.length, 1, "neither made a request");
});
