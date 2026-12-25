// The phone sign-in's routes (issue #72), over a real HTTP server on 127.0.0.1 with a fake authorization server. A spoofed Host on
// the call that starts a sign-in must end with no sign-in at all, and the return page must say nothing about what its address carried.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { startFakeOAuthMcp } from "./fake-oauth-mcp.mts";
import { createDiscoveredClient, discoverOAuth } from "./mcp-oauth-probe.mts";
import { configuredReturnOrigins, returnAddressFor } from "./oauth-return.mts";
import { createOAuthRoutes } from "./oauth-routes.mts";
import { createOAuthSignIn } from "./oauth-signin.mts";

const HOST = "kinbot.tail8c2e.ts.net";

async function setup(
  t: TestContext,
  {
    remote = true,
    access = true,
    gatewaySignsIn = false,
    refuseDelivery = false,
  }: { remote?: boolean; access?: boolean; gatewaySignsIn?: boolean; refuseDelivery?: boolean } = {},
) {
  const fake = await startFakeOAuthMcp();
  t.after(() => fake.close());
  const dir = await mkdtemp(path.join(tmpdir(), "kinbot-oauth-routes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const delivered: string[] = [];
  const logged: string[] = [];
  const signin = createOAuthSignIn({
    file: path.join(dir, "oauth-signins.json"),
    serverUrl: async (server) => (server === "gmail" ? fake.url : null),
    discover: (address) => discoverOAuth(address),
    clientFor: (loopbackOnly) => createDiscoveredClient({ loopbackOnly }),
    deliver: async (_server, _env, token) => {
      if (refuseDelivery) throw new Error("Kinbot's engine didn't answer");
      delivered.push(token);
    },
    log: (line) => logged.push(line),
  });
  const configured = configuredReturnOrigins({
    access: access ? { tailscale: { url: `https://${HOST}`, serving: true } } : null,
  });
  let port = 0;
  const gatewayAsked: string[] = [];
  const routes = createOAuthRoutes({
    signin,
    returnAddress: async (req) => returnAddressFor(req, { configured, isRemote: remote }),
    // This gateway's own loopback address, the way gateway.mts gives it (its port, never the page's Host).
    loopbackOrigin: () => `http://127.0.0.1:${port}`,
    gatewaySignsIn: async (server) => (gatewayAsked.push(server), gatewaySignsIn),
    send: (res, status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: (req) =>
      new Promise((resolve) => {
        let text = "";
        req.on("data", (chunk) => (text += chunk));
        req.on("end", () => resolve(JSON.parse(text || "{}")));
      }),
    requireJson: () => {},
    log: (line) => logged.push(line),
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))));
  port = (server.address() as AddressInfo).port;
  // `fetch` doesn't let a script write Host; a real client (or an attacker) can, so this goes through node:http.
  const call = (method: string, target: string, { host = HOST, body }: { host?: string; body?: unknown } = {}) =>
    new Promise<{ status: number; headers: Headers; text: string }>((resolve, reject) => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path: target,
          headers: { host, ...(body ? { "content-type": "application/json" } : {}) },
        },
        (reply) => {
          let text = "";
          reply.on("data", (chunk) => (text += chunk));
          reply.on("end", () =>
            resolve({
              status: reply.statusCode ?? 0,
              headers: new Headers(reply.headers as Record<string, string>),
              text,
            }),
          );
        },
      );
      request.on("error", reject);
      request.end(body ? JSON.stringify(body) : undefined);
    });
  return { fake, call, delivered, logged, port: () => port, gatewayAsked };
}

const start = (call: Awaited<ReturnType<typeof setup>>["call"], host = HOST, server = "gmail") =>
  call("POST", "/api/oauth/start", { host, body: { server } });

test("the return address route says where a sign-in would come back to", async (t) => {
  const { call } = await setup(t);
  assert.deepEqual(JSON.parse((await call("GET", "/api/oauth/return-address")).text), {
    kind: "remote",
    host: HOST,
    via: "tailscale",
    label: "Tailscale",
  });
  assert.deepEqual(JSON.parse((await call("GET", "/api/oauth/return-address", { host: "evil.example" })).text), {
    kind: "none",
    reason: "unlisted-address",
  });
});

test("the sign-in runs end to end through the routes, back to the Tailscale address", async (t) => {
  const { fake, call, delivered } = await setup(t);
  const started = await start(call);
  assert.equal(started.status, 200);
  const flow = JSON.parse(started.text);
  assert.equal(flow.state, "waiting");
  assert.deepEqual(fake.registrations[0]!.redirect_uris, [`https://${HOST}/oauth/callback`]);
  const consent = await fetch(flow.authorizationUrl, { redirect: "manual" });
  const back = new URL(consent.headers.get("location")!);
  assert.equal(back.host, HOST);
  // The browser follows it to the gateway: the same path and query, on the name it asked for.
  const page = await call("GET", back.pathname + back.search);
  assert.equal(page.status, 200);
  assert.match(page.text, /You're signed in/);
  assert.equal(page.headers.get("referrer-policy"), "no-referrer");
  assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.ok(!page.text.includes(back.searchParams.get("code")!));
  assert.deepEqual(JSON.parse((await call("GET", `/api/oauth/flows/${flow.id}`)).text).state, "connected");
  assert.deepEqual(delivered, ["fake-access-1"]);
  const needs = JSON.parse((await call("GET", "/api/oauth/needs")).text);
  assert.deepEqual(needs.servers, []);
  assert.deepEqual(
    needs.signedIn.map((entry: { server: string }) => entry.server),
    ["gmail"],
  );
  // Used once.
  assert.equal((await call("GET", back.pathname + back.search)).status, 400);
});

test("a spoofed Host on the call that starts a sign-in starts nothing: nothing is registered and no link is made", async (t) => {
  const { fake, call } = await setup(t);
  for (const host of ["evil.example", `${HOST}.evil.example`, "localhost:3780", `${HOST}:8443`]) {
    const refused = await start(call, host);
    assert.equal(refused.status, 409, host);
    assert.equal(JSON.parse(refused.text).code, "unlisted-address");
    assert.ok(!refused.text.includes("authorize"));
  }
  assert.equal(fake.registrations.length, 0);
});

test("no remote access, this computer, another machine and a bad server name are each told apart", async (t) => {
  const none = await setup(t, { access: false });
  assert.equal(JSON.parse((await start(none.call)).text).code, "no-remote-access");
  const local = await setup(t, { remote: false });
  assert.equal(JSON.parse((await start(local.call)).text).code, "local");
  const { call } = await setup(t);
  assert.equal(
    (await call("POST", "/api/oauth/start", { body: { server: "gmail", environmentId: "mac-mini" } })).status,
    409,
  );
  assert.equal((await call("POST", "/api/oauth/start", { body: { server: "../etc" } })).status, 400);
  assert.equal((await call("POST", "/api/oauth/start", { body: { server: "nothing" } })).status, 400);
});

test("cancelling a flow, a flow that is gone, and a return page that was never asked for", async (t) => {
  const { call } = await setup(t);
  const flow = JSON.parse((await start(call)).text);
  assert.equal(JSON.parse((await call("DELETE", `/api/oauth/flows/${flow.id}`)).text).state, "cancelled");
  assert.equal((await call("GET", "/api/oauth/flows/nope")).status, 404);
  const stray = await call("GET", "/oauth/callback?code=x&state=y");
  assert.equal(stray.status, 400);
  assert.match(stray.text, /isn't valid/);
  const needs = JSON.parse((await call("GET", "/api/oauth/needs")).text);
  assert.deepEqual(needs, { servers: [], signedIn: [] });
});

test("on this computer, a server T3's gateway can't sign in is signed in by Kinbot and comes back to this gateway's loopback address", async (t) => {
  const { fake, call, delivered, port, gatewayAsked } = await setup(t, { remote: false });
  const here = `127.0.0.1:${port()}`;
  // Without asking for it (a chat's notice: the agent's own sign-in works here), this computer still gets T3's.
  assert.equal(JSON.parse((await start(call, here)).text).code, "local");
  const started = await call("POST", "/api/oauth/start", {
    host: "localhost:5173",
    body: { server: "gmail", onThisComputer: true },
  });
  assert.equal(started.status, 200);
  const flow = JSON.parse(started.text);
  assert.deepEqual(gatewayAsked, ["gmail"]);
  assert.deepEqual(flow.returnAddress, { host: here, via: "this-computer", label: "this computer" });
  // The return address is this gateway's own loopback origin, whatever Host the page was opened by.
  assert.deepEqual(fake.registrations[0]!.redirect_uris, [`http://${here}/oauth/callback`]);
  const consent = await fetch(flow.authorizationUrl, { redirect: "manual" });
  const back = new URL(consent.headers.get("location")!);
  assert.equal(back.origin, `http://${here}`);
  const page = await call("GET", back.pathname + back.search, { host: here });
  assert.match(page.text, /You're signed in/);
  assert.equal(JSON.parse((await call("GET", `/api/oauth/flows/${flow.id}`, { host: here })).text).state, "connected");
  assert.deepEqual(delivered, ["fake-access-1"]);
});

test("on this computer, a server T3's gateway can sign in stays T3's, and a remote request never gets the loopback address", async (t) => {
  const gateway = await setup(t, { remote: false, gatewaySignsIn: true });
  const refused = await gateway.call("POST", "/api/oauth/start", {
    host: `127.0.0.1:${gateway.port()}`,
    body: { server: "gmail", onThisComputer: true },
  });
  assert.equal(JSON.parse(refused.text).code, "local");
  assert.equal(gateway.fake.registrations.length, 0);
  const remote = await setup(t);
  const flow = JSON.parse(
    (await remote.call("POST", "/api/oauth/start", { body: { server: "gmail", onThisComputer: true } })).text,
  );
  assert.equal(flow.returnAddress.via, "tailscale");
  assert.deepEqual(remote.fake.registrations[0]!.redirect_uris, [`https://${HOST}/oauth/callback`]);
  assert.deepEqual(remote.gatewayAsked, []);
});

test("a sign-in that fails on this computer says why on the return page and in the log, never with the code", async (t) => {
  const { call, port, logged } = await setup(t, { remote: false, refuseDelivery: true });
  const here = `127.0.0.1:${port()}`;
  const flow = JSON.parse(
    (await call("POST", "/api/oauth/start", { host: here, body: { server: "gmail", onThisComputer: true } })).text,
  );
  const back = new URL((await fetch(flow.authorizationUrl, { redirect: "manual" })).headers.get("location")!);
  const page = await call("GET", back.pathname + back.search, { host: here });
  assert.equal(page.status, 400);
  assert.match(page.text, /Couldn't finish signing in/);
  assert.match(page.text, /T3 Code didn't save it/);
  assert.ok(!page.text.includes(back.searchParams.get("code")!));
  const failed = JSON.parse((await call("GET", `/api/oauth/flows/${flow.id}`, { host: here })).text);
  assert.deepEqual([failed.state, failed.failure], ["failed", { reason: "delivery" }]);
  assert.deepEqual(logged, ["oauth: sign-in to gmail failed: T3 Code didn't save the token"]);
});
