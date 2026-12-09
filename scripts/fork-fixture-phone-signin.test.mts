// fork: signing in to a connected app from the phone (issue #72), against the real gateway and the fake T3, with a fake OAuth server. "The phone" is a
// client that reaches the gateway under its Tailscale name: the same socket on 127.0.0.1, but with that `Host`, which is what Tailscale Serve and a
// Cloudflare tunnel send. Nothing here reaches a real MCP server, authorization server or T3.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { startFakeOAuthMcp } from "../server/fork-fake-oauth-mcp.mts";

type Json = any;
const HOST = "kinbot.tail8c2e.ts.net";

/** A request as the phone makes it: whatever the socket, the `Host` (and the `Origin`, for a change) is the remote name. */
function phone(
  fixture: { url: string },
  method: string,
  path: string,
  { host = HOST, body }: { host?: string; body?: unknown } = {},
) {
  const { port } = new URL(fixture.url);
  return new Promise<{ status: number; body: Json; text: string; headers: http.IncomingHttpHeaders }>(
    (resolve, reject) => {
      const request = http.request(
        {
          host: "127.0.0.1",
          port,
          method,
          path,
          headers: { host, origin: `https://${host}`, ...(body ? { "content-type": "application/json" } : {}) },
        },
        (reply) => {
          let text = "";
          reply.on("data", (chunk) => (text += chunk));
          reply.on("end", () => {
            let parsed: Json = null;
            try {
              parsed = JSON.parse(text);
            } catch {
              // A page, not JSON.
            }
            resolve({ status: reply.statusCode ?? 0, body: parsed, text, headers: reply.headers });
          });
        },
      );
      request.on("error", reject);
      request.end(body ? JSON.stringify(body) : undefined);
    },
  );
}

test(
  "a sign-in started from the phone comes back to the Tailscale address, and a spoofed Host starts nothing",
  { timeout: 120000 },
  async () => {
    const oauth = await startFakeOAuthMcp({ registration: "dynamic" });
    const fixture = await createFixture({ scenario: "connectors", appUrl: `https://${HOST}` });
    try {
      assert.equal(
        (await fixture.request("/api/mcp/servers/gmail", "PUT", { enabled: true, url: oauth.url, headers: {} })).status,
        200,
      );

      // The computer: the same socket with its own name. T3's sign-in does it there; this route says so.
      const here = await fixture.request("/api/oauth/start", "POST", { server: "gmail" });
      assert.equal(here.status, 409);
      assert.equal(here.body.code, "local");

      // The phone, asked by an address Kinbot isn't set up on: nothing starts, nothing is registered.
      for (const host of ["evil.example", `${HOST}.evil.example`, `${HOST}:8443`]) {
        const spoofed = await phone(fixture, "POST", "/api/oauth/start", { host, body: { server: "gmail" } });
        assert.equal(spoofed.status, 409, host);
        assert.equal(spoofed.body.code, "unlisted-address", host);
      }
      assert.equal(oauth.registrations.length, 0);

      // The phone, by its Tailscale name.
      assert.deepEqual((await phone(fixture, "GET", "/api/oauth/return-address")).body, {
        kind: "remote",
        host: HOST,
        via: "app-url",
        label: "your address",
      });
      const started = await phone(fixture, "POST", "/api/oauth/start", { body: { server: "gmail" } });
      assert.equal(started.status, 200, started.text);
      const flow: Json = started.body;
      assert.equal(flow.state, "waiting");
      assert.deepEqual(oauth.registrations[0]!.redirect_uris, [`https://${HOST}/oauth/callback`]);
      assert.equal(new URL(flow.authorizationUrl).searchParams.get("redirect_uri"), `https://${HOST}/oauth/callback`);
      assert.ok(!flow.authorizationUrl.includes("localhost"), "the sign-in never names localhost");

      // The person approves on the sign-in page; it sends the phone's browser to the return address, which the tunnel brings to the gateway.
      const approved = await fetch(flow.authorizationUrl, { redirect: "manual" });
      const back = new URL(approved.headers.get("location")!);
      assert.equal(back.origin, `https://${HOST}`);
      const page = await phone(fixture, "GET", back.pathname + back.search);
      assert.equal(page.status, 200, page.text);
      assert.match(page.text, /You're signed in/);
      assert.equal(page.headers["referrer-policy"], "no-referrer");

      const done = await phone(fixture, "GET", `/api/oauth/flows/${flow.id}`);
      assert.equal(done.body.state, "connected");
      // T3 got the token as a secret header; the app is told only that one is stored.
      const list = (await fixture.request("/api/mcp")).body;
      assert.deepEqual(list.servers.gmail.headers, { Authorization: { stored: true } });
      assert.equal(list.servers.gmail.url, oauth.url);
      const shown = JSON.stringify([done.body, list, (await phone(fixture, "GET", "/api/oauth/needs")).body]);
      assert.ok(!shown.includes("fake-access") && !shown.includes("fake-refresh"), "no token in any answer");
      assert.deepEqual(
        (await phone(fixture, "GET", "/api/oauth/needs")).body.signedIn.map((entry: Json) => entry.server),
        ["gmail"],
      );
      // The return page is used once.
      assert.equal((await phone(fixture, "GET", back.pathname + back.search)).status, 400);
      // Removing the server forgets the sign-in: nothing of it is left to renew or to hide a later notice.
      assert.equal((await fixture.request("/api/mcp/servers/gmail", "DELETE")).status, 200);
      let left = (await phone(fixture, "GET", "/api/oauth/needs")).body.signedIn;
      for (let attempt = 0; attempt < 20 && left.length; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        left = (await phone(fixture, "GET", "/api/oauth/needs")).body.signedIn;
      }
      assert.deepEqual(left, []);
    } finally {
      await fixture.close();
      await oauth.close();
    }
  },
);

test("with no way in set up, the phone is told remote access comes first", { timeout: 120000 }, async () => {
  const oauth = await startFakeOAuthMcp();
  const fixture = await createFixture({ scenario: "connectors" });
  try {
    await fixture.request("/api/mcp/servers/gmail", "PUT", { enabled: true, url: oauth.url, headers: {} });
    const refused = await phone(fixture, "POST", "/api/oauth/start", { body: { server: "gmail" } });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "no-remote-access");
    assert.equal(oauth.registrations.length, 0);
  } finally {
    await fixture.close();
    await oauth.close();
  }
});
