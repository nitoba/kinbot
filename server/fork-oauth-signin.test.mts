// fork: Kinbot's own sign-in to an MCP server, from the phone (issue #72), against a fake authorization server on 127.0.0.1. Nothing here
// reaches a real MCP server, authorization server or T3 Code. The "browser" is the test: it follows the fake consent screen's redirect by hand.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { startFakeOAuthMcp, type FakeOAuthOptions } from "./fork-fake-oauth-mcp.mts";
import { createDiscoveredClient, discoverOAuth } from "./fork-mcp-oauth-probe.mts";
import { createOAuthSignIn, FLOW_TTL_MS, type FlowView } from "./fork-oauth-signin.mts";

const ORIGIN = "https://kinbot.tail8c2e.ts.net";
const HOST = "kinbot.tail8c2e.ts.net";

async function setup(t: TestContext, options: FakeOAuthOptions = {}, extra: { deliver?: () => Promise<void> } = {}) {
  const fake = await startFakeOAuthMcp(options);
  t.after(() => fake.close());
  const dir = await mkdtemp(path.join(tmpdir(), "kinbot-signin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const clock = { at: 1_000_000 };
  const delivered: { server: string; token: string }[] = [];
  const changed: string[] = [];
  const signin = createOAuthSignIn({
    file: path.join(dir, "oauth-signins.json"),
    now: () => clock.at,
    serverUrl: async (server) => (server === "gmail" ? fake.url : null),
    discover: (address) => discoverOAuth(address),
    clientFor: (loopbackOnly) => createDiscoveredClient({ loopbackOnly }),
    deliver: async (server, _env, token) => {
      await extra.deliver?.();
      delivered.push({ server, token });
    },
    changed: (server) => changed.push(server),
  });
  return { fake, signin, clock, delivered, changed, file: path.join(dir, "oauth-signins.json") };
}

/** The person approves on the sign-in page: the consent screen sends the browser back to the redirect address it was given. */
async function approve(view: FlowView, extra = "") {
  const reply = await fetch(view.authorizationUrl! + extra, { redirect: "manual" });
  const location = reply.headers.get("location");
  assert.ok(location, `the consent screen answered ${reply.status}`);
  return new URL(location);
}

test("the whole sign-in: the return address is the one Kinbot was reached on, and the token goes to T3 as a header", async (t) => {
  const { fake, signin, delivered, changed, file } = await setup(t);
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  assert.equal(started.state, "waiting");
  assert.deepEqual(started.returnAddress, { host: HOST, via: "tailscale", label: "Tailscale" });
  // The client was registered with the return address, and nothing else.
  assert.deepEqual(fake.registrations[0]!.redirect_uris, [`${ORIGIN}/oauth/callback`]);
  const asked = new URL(started.authorizationUrl!);
  assert.equal(asked.searchParams.get("redirect_uri"), `${ORIGIN}/oauth/callback`);
  assert.equal(asked.searchParams.get("code_challenge_method"), "S256");
  assert.equal(asked.searchParams.get("resource"), fake.url);
  assert.equal(asked.searchParams.get("scope"), "read write");
  // The sign-in page sends the browser back to the Tailscale address, never to localhost.
  const back = await approve(started);
  assert.equal(back.origin, ORIGIN);
  assert.equal(back.pathname, "/oauth/callback");
  const done = await signin.callback(back.searchParams, HOST);
  assert.equal(done.flow?.state, "connected");
  assert.deepEqual(delivered, [{ server: "gmail", token: "fake-access-1" }]);
  assert.deepEqual(changed, ["gmail"]);
  assert.equal(fake.grants[0]!.redirect_uri, `${ORIGIN}/oauth/callback`);
  assert.equal(fake.grants[0]!.resource, fake.url);
  assert.equal((await signin.status(started.id))?.state, "connected");
  // What is kept: the refresh token, 0600, and no access token.
  const kept = await readFile(file, "utf8");
  assert.match(kept, /fake-refresh-1/);
  assert.doesNotMatch(kept, /fake-access-1/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  // And what the page is told carries no code, token or state (the sign-in link itself, which the browser opens, has its state in it).
  const told = JSON.stringify([{ ...started, authorizationUrl: null }, done.flow, await signin.status(started.id)]);
  for (const secret of [back.searchParams.get("code")!, back.searchParams.get("state")!, "fake-access", "fake-refresh"])
    assert.ok(!told.includes(secret), `the answer leaked ${secret}`);
});

test("a code is traded only once, and only for a state Kinbot made", async (t) => {
  const { fake, signin } = await setup(t);
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(started);
  assert.equal((await signin.callback(back.searchParams, HOST)).flow?.state, "connected");
  assert.equal((await signin.callback(back.searchParams, HOST)).flow, null);
  const forged = new URLSearchParams({ code: "stolen", state: "made-up" });
  assert.equal((await signin.callback(forged, HOST)).flow, null);
  assert.equal(fake.grants.length, 1);
});

test("a return by another name fails as the wrong address and the code is never traded", async (t) => {
  const { fake, signin, delivered } = await setup(t);
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(started);
  const done = await signin.callback(back.searchParams, "localhost:3780");
  assert.equal(done.flow?.state, "failed");
  assert.deepEqual(done.flow?.failure, { reason: "wrong-address", sentTo: "localhost:3780" });
  assert.equal(fake.grants.length, 0);
  assert.deepEqual(delivered, []);
  // A host that isn't even a name is not shown back.
  const again = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const second = await approve(again);
  const spoofed = await signin.callback(second.searchParams, "<script>alert(1)</script>");
  assert.deepEqual(spoofed.flow?.failure, { reason: "wrong-address", sentTo: null });
});

test("the Host header written on the call that starts a sign-in can't change where the code goes", async (t) => {
  // The origin is given by the gateway from `returnAddressFor`, which only accepts configured ones (fork-oauth-return.test.mts).
  // Whatever the origin is, the registered and requested redirect addresses are that origin's and nothing else.
  const { fake, signin } = await setup(t);
  const started = await signin.start({
    server: "gmail",
    origin: "https://quiet-river-1234.trycloudflare.com",
    via: "cloudflare",
  });
  assert.deepEqual(fake.registrations[0]!.redirect_uris, ["https://quiet-river-1234.trycloudflare.com/oauth/callback"]);
  assert.equal(
    new URL(started.authorizationUrl!).searchParams.get("redirect_uri"),
    "https://quiet-river-1234.trycloudflare.com/oauth/callback",
  );
  assert.equal(started.returnAddress.label, "Cloudflare");
});

test("a link lasts ten minutes, and a code that comes after that is not traded", async (t) => {
  const { fake, signin, clock } = await setup(t);
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(started);
  clock.at += FLOW_TTL_MS + 1;
  assert.equal((await signin.status(started.id))?.state, "expired");
  assert.equal((await signin.status(started.id))?.authorizationUrl, null);
  assert.equal((await signin.callback(back.searchParams, HOST)).flow?.state, "expired");
  assert.equal(fake.grants.length, 0);
  clock.at += 2 * 60_000;
  await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" }); // prunes
  assert.equal(await signin.status(started.id), null);
});

test("cancelling, and refusing on the sign-in page, end it as cancelled", async (t) => {
  const { fake, signin } = await setup(t);
  const first = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  assert.equal(signin.cancel(first.id)?.state, "cancelled");
  const back = await approve(first);
  assert.equal((await signin.callback(back.searchParams, HOST)).flow, null);
  const second = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const denied = await approve(second, "&deny=1");
  assert.equal((await signin.callback(denied.searchParams, HOST)).flow?.state, "cancelled");
  assert.equal(fake.grants.length, 0);
});

test("an authorization server that won't take the return address says so, with no flow started", async (t) => {
  const { signin } = await setup(t, { rejectRegistration: true });
  const refused = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  assert.equal(refused.state, "failed");
  assert.deepEqual(refused.failure, { reason: "redirect-rejected" });
  assert.equal(refused.id, "");
});

test("a server that needs a Client ID made on its platform, or no sign-in, is left to T3's sign-in", async (t) => {
  for (const options of [
    { registration: "manual" as const },
    { registration: "cimd" as const },
    { mode: "open" as const },
  ]) {
    const { signin } = await setup(t, options);
    const answer = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
    assert.deepEqual(answer.failure, { reason: "unsupported" }, JSON.stringify(options));
  }
  const { signin } = await setup(t);
  await assert.rejects(signin.start({ server: "nothing", origin: ORIGIN, via: "tailscale" }), /no web address/);
});

test("a token T3 won't take is a failure, and nothing is kept", async (t) => {
  const { signin, file } = await setup(t, {}, { deliver: () => Promise.reject(new Error("T3 said no")) });
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const done = await signin.callback((await approve(started)).searchParams, HOST);
  assert.deepEqual(done.flow?.failure, { reason: "delivery" });
  await assert.rejects(readFile(file, "utf8"), { code: "ENOENT" });
});

test("a sign-in finished by another device while this one waits reads as done elsewhere", async (t) => {
  const { signin, clock } = await setup(t);
  const here = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  clock.at += 5_000;
  const there = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  await signin.callback((await approve(there)).searchParams, HOST);
  const waiting = await signin.status(here.id);
  assert.equal(waiting?.state, "elsewhere");
  assert.equal(waiting?.authorizationUrl, null);
  assert.equal(waiting?.connectedAt, new Date(clock.at).toISOString());
});

test("a token is traded for a new one before it expires, and a refusal lists the server as needing a sign-in", async (t) => {
  const { fake, signin, delivered, clock, changed } = await setup(t, { expiresIn: 300 });
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  await signin.callback((await approve(started)).searchParams, HOST);
  assert.deepEqual(await signin.refreshDue(), ["gmail"]); // 300 s is inside the 10 minutes it refreshes ahead
  assert.deepEqual(
    delivered.map((entry) => entry.token),
    ["fake-access-1", "fake-access-2"],
  );
  assert.deepEqual(
    fake.grants.map((grant) => grant.grant),
    ["authorization_code", "refresh_token"],
  );
  assert.deepEqual(await signin.needSignIn(), []);
  // A token with time left isn't traded.
  const { signin: calm, delivered: calmDelivered } = await setup(t);
  await calm.callback(
    (await approve(await calm.start({ server: "gmail", origin: ORIGIN, via: "tailscale" }))).searchParams,
    HOST,
  );
  assert.deepEqual(await calm.refreshDue(), []);
  assert.equal(calmDelivered.length, 1);
  // The authorization server refusing the refresh token.
  const { signin: revoked, changed: revokedChanged } = await setup(t, { expiresIn: 300, refuseRefresh: true });
  await revoked.callback(
    (await approve(await revoked.start({ server: "gmail", origin: ORIGIN, via: "tailscale" }))).searchParams,
    HOST,
  );
  assert.deepEqual(await revoked.refreshDue(), ["gmail"]);
  assert.deepEqual(await revoked.needSignIn(), [{ server: "gmail", environmentId: null }]);
  assert.deepEqual(revokedChanged, ["gmail", "gmail"]);
  assert.deepEqual(await revoked.refreshDue(), []); // not asked again
  // Signing in again clears it.
  await revoked.callback(
    (await approve(await revoked.start({ server: "gmail", origin: ORIGIN, via: "tailscale" }))).searchParams,
    HOST,
  );
  assert.deepEqual(await revoked.needSignIn(), []);
  void clock;
  void changed;
});
