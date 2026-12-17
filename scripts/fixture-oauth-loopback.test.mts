// The Needs you card's Sign in on the computer Kinbot runs on (issue #72), against the real gateway and the fake T3, with a fake authorization
// server that answers the way Nubank's does: `iss` required (RFC 9207), public client (`none`), no refresh token. T3's Labs MCP Gateway is off,
// so Kinbot signs in itself and the browser comes back to this gateway's loopback address. Nothing here reaches a real server.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { startFakeOAuthMcp } from "../server/fake-oauth-mcp.mts";

test(
  "on the computer, a sign-in approved in another tab gives T3 the token, keeps the record and clears Needs you",
  { timeout: 120000 },
  async () => {
    const oauth = await startFakeOAuthMcp({ registration: "dynamic", issParameter: true, noRefreshToken: true });
    const fixture = await createFixture({ scenario: "connectors" });
    try {
      const put = await fixture.request("/api/mcp/servers/nubank", "PUT", {
        enabled: true,
        url: oauth.url,
        headers: {},
      });
      assert.equal(put.status, 200);
      const started = await fixture.request("/api/oauth/start", "POST", { server: "nubank", onThisComputer: true });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      const flow = started.body;
      const { port } = new URL(fixture.url);
      assert.deepEqual(flow.returnAddress, { host: `127.0.0.1:${port}`, via: "this-computer", label: "this computer" });
      assert.deepEqual(oauth.registrations[0]!.redirect_uris, [`http://127.0.0.1:${port}/oauth/callback`]);

      // The person approves in the sign-in tab; it lands on this gateway's return page (a page of the gateway's, not the app's).
      const back = new URL((await fetch(flow.authorizationUrl, { redirect: "manual" })).headers.get("location")!);
      assert.equal(back.origin, `http://127.0.0.1:${port}`);
      assert.ok(back.searchParams.get("iss"));
      const page = await fetch(back.href);
      const text = await page.text();
      assert.equal(page.status, 200);
      assert.match(text, /You're signed in/);
      assert.match(text, /close this tab/);
      assert.doesNotMatch(text, /id="root"/, "the return page is the gateway's, never the app shell");

      // The sheet's poll reads it connected; T3 holds the token as a secret header; Needs you lists it as signed in by Kinbot.
      assert.equal((await fixture.request(`/api/oauth/flows/${flow.id}`)).body.state, "connected");
      assert.deepEqual((await fixture.request("/api/mcp")).body.servers.nubank.headers, {
        Authorization: { stored: true },
      });
      const needs = (await fixture.request("/api/oauth/needs")).body;
      assert.deepEqual(needs.servers, []);
      assert.deepEqual(
        needs.signedIn.map((entry: { server: string }) => entry.server),
        ["nubank"],
      );
    } finally {
      await fixture.close();
      await oauth.close();
    }
  },
);
