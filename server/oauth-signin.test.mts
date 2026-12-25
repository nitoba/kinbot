// Kinbot's own sign-in to an MCP server, from the phone (issue #72), against a fake authorization server on 127.0.0.1. Nothing here
// reaches a real MCP server, authorization server or T3 Code. The "browser" is the test: it follows the fake consent screen's redirect by hand.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { startFakeOAuthMcp, type FakeOAuthOptions } from "./fake-oauth-mcp.mts";
import { createDiscoveredClient, discoverOAuth } from "./mcp-oauth-probe.mts";
import { createOAuthSignIn, FLOW_TTL_MS, type FlowView } from "./oauth-signin.mts";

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
  const logged: string[] = [];
  // What a test changes while the sign-in runs: where T3 says the server is (null: removed), and whether T3 takes the token.
  const control: {
    url: string | null | undefined;
    failDeliver: boolean;
    delivered: { token: string; expectedUrl: string }[];
  } = {
    url: undefined,
    failDeliver: false,
    delivered: [],
  };
  const signin = createOAuthSignIn({
    file: path.join(dir, "oauth-signins.json"),
    now: () => clock.at,
    serverUrl: async (server) => (server === "gmail" ? (control.url === undefined ? fake.url : control.url) : null),
    discover: (address) => discoverOAuth(address),
    clientFor: (loopbackOnly) => createDiscoveredClient({ loopbackOnly }),
    deliver: async (server, _env, token, expectedUrl) => {
      await extra.deliver?.();
      if (control.failDeliver) throw new Error("Kinbot's engine didn't answer");
      delivered.push({ server, token });
      control.delivered.push({ token, expectedUrl });
    },
    changed: (server) => changed.push(server),
    log: (line) => logged.push(line),
  });
  return { fake, signin, clock, delivered, changed, control, logged, file: path.join(dir, "oauth-signins.json") };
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
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600);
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
  // The origin is given by the gateway from `returnAddressFor`, which only accepts configured ones (oauth-return.test.mts).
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

// ---- Security review of #72: each of these failed before its fix ----

/** Signs `gmail` in and returns what a test needs next. */
async function signedIn(t: TestContext, options: FakeOAuthOptions = {}) {
  const env = await setup(t, options);
  const started = await env.signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const done = await env.signin.callback((await approve(started)).searchParams, HOST);
  assert.equal(done.flow?.state, "connected");
  return env;
}

test("B1: a server pointed at another address never gets the token, at refresh or at sign-in, and its record goes", async (t) => {
  const { fake, signin, control, delivered } = await signedIn(t, { expiresIn: 300 });
  control.url = "https://evil.example/mcp";
  assert.deepEqual(await signin.refreshDue(), ["gmail"]);
  assert.deepEqual(
    delivered.map((entry) => entry.token),
    ["fake-access-1"],
    "no bearer for the new address",
  );
  assert.deepEqual(
    fake.grants.map((grant) => grant.grant),
    ["authorization_code"],
    "the refresh token isn't even traded",
  );
  assert.deepEqual(await signin.signedIn(), []);
  assert.deepEqual(await signin.needSignIn(), []);
  // The same while the person is still signing in: the address changed between the start and the return.
  control.url = undefined;
  const second = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(second);
  control.url = "https://evil.example/mcp";
  const done = await signin.callback(back.searchParams, HOST);
  assert.deepEqual(done.flow?.failure, { reason: "changed" });
  assert.equal(delivered.length, 1, "still only the first token");
  // A server that was removed is the same.
  control.url = undefined;
  const third = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const again = await approve(third);
  control.url = null;
  assert.deepEqual((await signin.callback(again.searchParams, HOST)).flow?.failure, { reason: "changed" });
});

test("B1: a record whose server is removed or renamed is dropped, and a changed address is a new server (no client reused)", async (t) => {
  const { fake, signin, control } = await signedIn(t, { expiresIn: 300 });
  control.url = null;
  assert.deepEqual(await signin.refreshDue(), ["gmail"]);
  assert.deepEqual(await signin.signedIn(), []);
  await signedInAgain(signin, control, fake);
  await signin.forget("gmail");
  assert.deepEqual(await signin.signedIn(), []);
  // The address changes (same server name): the registered client of the old one isn't reused.
  const before = fake.registrations.length;
  await signedInAgain(signin, control, fake);
  control.url = `${fake.url}?tenant=2`;
  await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  assert.equal(fake.registrations.length, before + 2, "registered again for the new address");
});

async function signedInAgain(
  signin: Awaited<ReturnType<typeof setup>>["signin"],
  control: { url: string | null | undefined },
  fake: { url: string },
) {
  control.url = fake.url;
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  assert.equal((await signin.callback((await approve(started)).searchParams, HOST)).flow?.state, "connected");
}

test("B2: a rotated refresh token is kept even when T3 doesn't take the new access token, and the next round uses it", async (t) => {
  const { fake, signin, control, delivered, file } = await signedIn(t, { expiresIn: 300 });
  control.failDeliver = true;
  assert.deepEqual(await signin.refreshDue(), []);
  assert.match(await readFile(file, "utf8"), /fake-refresh-2/, "the new refresh token is on disk");
  control.failDeliver = false;
  assert.deepEqual(await signin.refreshDue(), ["gmail"]);
  assert.deepEqual(await signin.needSignIn(), [], "not asked to sign in again");
  assert.deepEqual(
    delivered.map((entry) => entry.token),
    ["fake-access-1", "fake-access-3"],
  );
  assert.deepEqual(
    fake.grants.map((grant) => grant.grant),
    ["authorization_code", "refresh_token", "refresh_token"],
  );
});

test("M1: an answer naming another authorization server is refused (RFC 9207), and one that must name it and doesn't", async (t) => {
  const { fake, signin, delivered } = await setup(t, { issParameter: true });
  // The honest answer carries `iss` and connects.
  const good = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  assert.equal((await signin.callback((await approve(good)).searchParams, HOST)).flow?.state, "connected");
  // Another authorization server's `iss`: refused, the code is never traded.
  const forged = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(forged);
  back.searchParams.set("iss", "https://attacker.example");
  assert.deepEqual((await signin.callback(back.searchParams, HOST)).flow?.failure, { reason: "refused" });
  // The authorization server says it always names itself, and this answer doesn't.
  const missing = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const bare = await approve(missing);
  bare.searchParams.delete("iss");
  assert.deepEqual((await signin.callback(bare.searchParams, HOST)).flow?.failure, { reason: "refused" });
  // A trailing slash on the same issuer is the same issuer.
  const slash = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const withSlash = await approve(slash);
  withSlash.searchParams.set("iss", withSlash.searchParams.get("iss") + "/");
  assert.equal((await signin.callback(withSlash.searchParams, HOST)).flow?.state, "connected");
  assert.equal(fake.grants.length, 2, "only the two honest answers traded a code");
  assert.equal(delivered.length, 2);
});

test("M1: an authorization server that doesn't use `iss` is not asked for it", async (t) => {
  const { signin } = await setup(t); // no issParameter
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(started);
  assert.equal(back.searchParams.get("iss"), null);
  assert.equal((await signin.callback(back.searchParams, HOST)).flow?.state, "connected");
  // ...but one that sends an `iss` that isn't its own is refused all the same.
  const forged = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const other = await approve(forged);
  other.searchParams.set("iss", "https://attacker.example");
  assert.equal((await signin.callback(other.searchParams, HOST)).flow?.state, "failed");
});

test("M2: a token that ran out with no refresh token to renew it needs the person, and is listed", async (t) => {
  const { signin, clock } = await signedIn(t, { expiresIn: 300, noRefreshToken: true });
  assert.deepEqual(await signin.needSignIn(), [], "still good for five minutes");
  assert.equal((await signin.signedIn())[0]!.needsSignIn, false);
  clock.at += 301_000;
  assert.deepEqual(await signin.needSignIn(), [{ server: "gmail", environmentId: null }]);
  assert.equal((await signin.signedIn())[0]!.needsSignIn, true, "so no notice is answered by it");
  assert.deepEqual(await signin.refreshDue(), [], "nothing to trade");
});

test("M3: two answers with the same state trade the code once", async (t) => {
  const { fake, signin, delivered } = await setup(t, { tokenDelayMs: 100 });
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(started);
  const [first, second] = await Promise.all([
    signin.callback(back.searchParams, HOST),
    signin.callback(back.searchParams, HOST),
  ]);
  assert.equal(fake.grants.filter((grant) => grant.grant === "authorization_code").length, 1);
  assert.equal(first.flow?.state, "connected");
  assert.equal(second.flow, null);
  assert.equal(delivered.length, 1);
});

test("L1: cancelling while the code is being traded delivers nothing and keeps nothing", async (t) => {
  const { signin, delivered, file } = await setup(t, { tokenDelayMs: 150 });
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  const back = await approve(started);
  const pending = signin.callback(back.searchParams, HOST);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(signin.cancel(started.id)?.state, "cancelled");
  assert.equal((await pending).flow?.state, "cancelled");
  assert.deepEqual(delivered, []);
  assert.equal((await signin.status(started.id))?.state, "cancelled");
  await assert.rejects(readFile(file, "utf8"), { code: "ENOENT" });
});

test("L2: one refresh at a time per server, so a rotated token isn't spent twice", async (t) => {
  const { fake, signin } = await signedIn(t, { expiresIn: 300 });
  const [one, two] = await Promise.all([signin.refreshDue(), signin.refreshDue()]);
  assert.deepEqual([one, two].flat(), ["gmail"], "only one of the two rounds traded it");
  assert.equal(fake.grants.filter((grant) => grant.grant === "refresh_token").length, 1);
  assert.deepEqual(await signin.needSignIn(), []);
});

test("L2: a refusal of the old refresh token doesn't mark a sign-in that finished while it was asked", async (t) => {
  const settings: FakeOAuthOptions = { expiresIn: 300, refuseRefresh: true };
  const { signin } = await signedIn(t, settings);
  settings.refreshDelayMs = 300; // the refresh is slow; the person's new sign-in is not
  const refreshing = signin.refreshDue();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  assert.equal((await signin.callback((await approve(started)).searchParams, HOST)).flow?.state, "connected");
  await refreshing;
  assert.deepEqual(await signin.needSignIn(), [], "the new sign-in wasn't the one refused");
  assert.equal((await signin.signedIn())[0]!.needsSignIn, false);
});

test("the sign-in on this computer, as Nubank's authorization server answers: `iss` required, no refresh token, nothing logged", async (t) => {
  const { fake, signin, delivered, logged, file } = await setup(t, { issParameter: true, noRefreshToken: true });
  const loopback = "http://127.0.0.1:3780";
  const started = await signin.start({ server: "gmail", origin: loopback, via: "this-computer" });
  assert.deepEqual(fake.registrations[0]!.redirect_uris, [`${loopback}/oauth/callback`]);
  const back = await approve(started);
  assert.equal(back.origin, loopback);
  assert.ok(back.searchParams.get("iss"));
  assert.equal((await signin.callback(back.searchParams, "127.0.0.1:3780")).flow?.state, "connected");
  assert.deepEqual(delivered, [{ server: "gmail", token: "fake-access-1" }]);
  // The record is kept with no refresh token, and the server reads as signed in (not as needing the person) until the token runs out.
  assert.equal(JSON.parse(await readFile(file, "utf8"))["local\ngmail"].refreshToken, null);
  assert.deepEqual(
    (await signin.signedIn()).map(({ server, needsSignIn }) => ({ server, needsSignIn })),
    [{ server: "gmail", needsSignIn: false }],
  );
  assert.deepEqual(logged, []);
});

/** Exactly one log line, and what it says. */
function oneLine(lines: string[], pattern: RegExp) {
  assert.equal(lines.length, 1, lines.join("\n"));
  assert.match(lines[0]!, pattern);
}

test("every way a sign-in fails logs one line with the reason, and never a code, state, verifier or token", async (t) => {
  const { fake, signin, logged, control } = await setup(t, { issParameter: true });
  const secrets: string[] = [];
  const all: string[] = [];
  const run = async (extra = "", tamper: (query: URLSearchParams) => void = () => {}, host = HOST) => {
    const started = await signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
    const back = await approve(started, extra);
    secrets.push(back.searchParams.get("code") ?? "", back.searchParams.get("state")!);
    tamper(back.searchParams);
    logged.length = 0;
    const { flow } = await signin.callback(back.searchParams, host);
    all.push(...logged);
    return { flow, lines: [...logged] };
  };

  let got = await run("", (query) => query.delete("iss"));
  assert.equal(got.flow?.failure?.reason, "refused");
  oneLine(got.lines, /^oauth: sign-in to gmail failed: the answer carries no `iss`/);
  got = await run("", (query) => query.set("iss", "https://other.example"));
  oneLine(got.lines, /failed: the answer names another authorization server/);
  got = await run("", () => {}, "kinbot.evil.example");
  assert.equal(got.flow?.failure?.reason, "wrong-address");
  oneLine(got.lines, /failed: the browser came back on kinbot\.evil\.example instead of kinbot\.tail8c2e\.ts\.net/);
  got = await run("", (query) => query.set("code", "not-a-code"));
  oneLine(got.lines, /failed: its token endpoint answered HTTP 400, error=invalid_grant$/);
  control.failDeliver = true;
  got = await run();
  assert.equal(got.flow?.failure?.reason, "delivery");
  oneLine(got.lines, /failed: T3 Code didn't save the token$/);
  control.failDeliver = false;
  got = await run("&deny=1");
  assert.equal(got.flow?.state, "cancelled");
  oneLine(got.lines, /was declined on the sign-in page/);
  // A return Kinbot isn't waiting for: an unknown state, and none at all.
  logged.length = 0;
  assert.equal((await signin.callback(new URLSearchParams({ state: "made-up", code: "x" }), HOST)).flow, null);
  assert.equal((await signin.callback(new URLSearchParams({ code: "x" }), HOST)).flow, null);
  assert.equal(logged.length, 2);
  assert.match(logged[0]!, /isn't waiting for/);
  assert.match(logged[1]!, /with no state/);

  // A start that fails says why too.
  const rejecting = await setup(t, { rejectRegistration: true });
  await rejecting.signin.start({ server: "gmail", origin: ORIGIN, via: "tailscale" });
  oneLine(
    rejecting.logged,
    /^oauth: sign-in to gmail didn't start: its registration endpoint refused Kinbot \(HTTP 400, error=invalid_redirect_uri\)/,
  );

  const everything = [...all, ...logged, ...rejecting.logged].join("\n");
  for (const secret of [...secrets.filter(Boolean), "fake-access", "fake-refresh", "code_verifier"])
    assert.ok(!everything.includes(secret), `the log leaked ${secret}`);
  assert.ok(fake.grants.length >= 2);
});
