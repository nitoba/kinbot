// fork: how a signed-in token reaches T3 (issue #72, security review): only for the address it was obtained for, and a removed server forgets it.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createTokenDelivery, type TokenTarget } from "./fork-oauth-deliver.mts";
import { ServerChangedError } from "./fork-oauth-signin.mts";
import { createMcpRoutes } from "./routes/mcp.mts";

const URL_A = "https://mcp.example/mcp";

type Servers = Awaited<ReturnType<TokenTarget["list"]>>["servers"];
function target(servers: Servers) {
  const saved: { name: string; input: unknown; environmentId: string | null | undefined }[] = [];
  const fake: TokenTarget = {
    list: async () => ({ supported: true, servers }),
    save: async (name, input, environmentId) => void saved.push({ name, input, environmentId }),
  };
  return { fake, saved };
}

test("the token is written as the Authorization secret, with the other headers and the OAuth client kept", async () => {
  const { fake, saved } = target({
    gmail: {
      enabled: true,
      url: URL_A,
      headers: {
        "X-Team": "acme",
        authorization: { stored: true },
        "X-Key": { stored: true },
        "X-Gone": { stored: false },
      },
      oauth: { clientId: "client", clientSecret: { stored: true } },
    },
  });
  await createTokenDelivery(() => fake).deliver("gmail", null, "tok", URL_A);
  assert.deepEqual(saved, [
    {
      name: "gmail",
      environmentId: null,
      input: {
        enabled: true,
        url: URL_A,
        headers: { "X-Team": "acme", "X-Key": { stored: true }, Authorization: { secret: "Bearer tok" } },
        oauth: { clientId: "client", clientSecret: { stored: true } },
      },
    },
  ]);
});

test("B1: a server with another address (or none, or gone) never gets the token", async () => {
  const cases: Parameters<typeof target>[0][] = [
    { gmail: { enabled: true, url: "https://evil.example/mcp" } },
    { gmail: { enabled: true, url: `${URL_A}?x=1` } },
    { gmail: { enabled: true } },
    {},
  ];
  for (const servers of cases) {
    const { fake, saved } = target(servers);
    await assert.rejects(createTokenDelivery(() => fake).deliver("gmail", null, "tok", URL_A), ServerChangedError);
    assert.deepEqual(saved, [], JSON.stringify(servers));
  }
  // The same address spelled another way is the same address.
  const { fake, saved } = target({ gmail: { enabled: true, url: "https://MCP.example:443/mcp" } });
  await createTokenDelivery(() => fake).deliver("gmail", null, "tok", URL_A);
  assert.equal(saved.length, 1);
});

test("the server's address is read as T3 has it, or null", async () => {
  const { fake } = target({ gmail: { enabled: true, url: URL_A }, local: { enabled: true } });
  const delivery = createTokenDelivery(() => fake);
  assert.equal(await delivery.serverUrl("gmail", null), URL_A);
  assert.equal(await delivery.serverUrl("local", null), null);
  assert.equal(await delivery.serverUrl("nothing", null), null);
});

test("B1: removing a server from the settings forgets the sign-in Kinbot did for it", async (t) => {
  const removed: [string, string | undefined][] = [];
  const routes = createMcpRoutes({
    mcp: { save: async () => ({ servers: {} }) } as never,
    onRemoved: (name, environmentId) => removed.push([name, environmentId]),
    events: { emit: () => {} } as never,
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    readBody: async () => ({}),
    requireJson: () => {},
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))));
  const { port } = server.address() as AddressInfo;
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/mcp/servers/gmail`, { method: "DELETE" })).status, 200);
  assert.deepEqual(removed, [["gmail", undefined]]);
});
