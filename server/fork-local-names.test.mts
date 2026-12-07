// fork: names served by a portless proxy on this machine (issue #88): which hosts count as local, and which forwarded
// headers are believed. A request from a peer that isn't the loopback must stay what it was before.
import assert from "node:assert/strict";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { test } from "node:test";
import { requestIsRemote } from "./fork-providers-routes.mts";
import { forwardedFromThisMachine, localHost, localName } from "./fork-local-names.mts";
import { isLocalProfileRequest } from "./profiles.mts";
import { sameOriginRequest } from "./request-origin.mts";

const PORT = 3780;
// What a portless proxy on this machine sends the gateway (measured with portless 0.19.0 on https://x.localhost).
const portless = (name: string, extra: IncomingHttpHeaders = {}): IncomingHttpHeaders => ({
  host: name,
  "x-forwarded-for": "::1",
  "x-forwarded-proto": "https",
  "x-forwarded-host": name,
  "x-forwarded-port": "443",
  "x-portless-hops": "1",
  ...extra,
});
const request = (headers: IncomingHttpHeaders, remoteAddress = "127.0.0.1") =>
  ({ headers, socket: { remoteAddress } }) as unknown as IncomingMessage;

test("a name under .localhost counts, with or without a port, and nothing that only looks like one", () => {
  for (const host of [
    "kinbot.localhost",
    "feat-x.kinbot.localhost",
    "r6.feat-x.kinbot.localhost:443",
    "KINBOT.LOCALHOST:1355",
  ]) {
    assert.equal(localName(host, {}), true, host);
  }
  for (const host of [
    "localhost",
    ".localhost",
    "kinbot.localhost.",
    "kinbot.localhost.evil.example",
    "evil-localhost",
    "xlocalhost",
    "kinbot.local",
    "127.0.0.1",
    "",
    undefined,
    "evil.example:3780",
    "a b.localhost",
  ]) {
    assert.equal(localName(host, {}), false, String(host));
  }
});

test("the host portless gave this process counts, and only that one", () => {
  const env = { PORTLESS_URL: "https://kinbot.test" };
  assert.equal(localName("kinbot.test", env), true);
  assert.equal(localName("other.test", env), false);
  assert.equal(localName("kinbot.test.evil.example", env), false);
  assert.equal(localName("kinbot.test", { PORTLESS_URL: "not a url" }), false);
  assert.equal(localName("kinbot.test", {}), false);
});

test("loopback literals and local names are local hosts; foreign hosts are not", () => {
  for (const host of ["127.0.0.1:3780", "localhost:3780", "[::1]:3780", "kinbot.localhost"])
    assert.equal(localHost(host, {}), true, host);
  for (const host of ["bot.example.com", "192.168.1.20:3780", "kinbot.localhost.evil.example", undefined])
    assert.equal(localHost(host, {}), false, String(host));
});

test("forwarding headers from a proxy on this machine are believed, and no headers is fine", () => {
  assert.equal(forwardedFromThisMachine({}, {}), true);
  assert.equal(forwardedFromThisMachine(portless("kinbot.localhost"), {}), true);
  assert.equal(
    forwardedFromThisMachine(portless("kinbot.localhost", { "x-forwarded-for": "127.0.0.1, ::ffff:127.0.0.1" }), {}),
    true,
  );
});

test("forwarding headers that name another machine, a tunnel or a proxy of someone else are not", () => {
  for (const extra of [
    { "x-forwarded-for": "203.0.113.9" },
    { "x-forwarded-for": "::1, 203.0.113.9" },
    { "x-forwarded-for": "127.0.0.1:5000" },
    { "x-forwarded-for": "192.168.1.20" },
    { "x-forwarded-host": "bot.example.com" },
    { "x-forwarded-host": "kinbot.localhost, bot.example.com" },
    { "x-forwarded-proto": "gopher" },
    { forwarded: "for=203.0.113.9" },
    { "cf-ray": "abc" },
    { "cf-connecting-ip": "203.0.113.9" },
    { "tailscale-user-login": "me@example.com" },
    { "tailscale-funnel-request": "?1" },
    { "x-real-ip": "203.0.113.9" },
  ])
    assert.equal(forwardedFromThisMachine(portless("kinbot.localhost", extra), {}), false, JSON.stringify(extra));
});

test("Origin: the page behind a local portless proxy is the app's own, whatever the dev server did to Host", () => {
  const policy = { allowLoopback: true };
  // portless straight to the gateway: Host and Origin are the same name.
  assert.equal(
    sameOriginRequest(request(portless("kinbot.localhost", { origin: "https://kinbot.localhost" })), policy),
    true,
  );
  // portless -> Vite dev server -> gateway: Vite rewrites Host (changeOrigin); the name is left in X-Forwarded-Host.
  const behindVite = portless("feat-x.kinbot.localhost", {
    host: "127.0.0.1:3780",
    origin: "https://feat-x.kinbot.localhost",
  });
  assert.equal(sameOriginRequest(request(behindVite), policy), true);
});

// portless -> Vite dev server -> gateway, with something changed.
const behindVite = (extra: IncomingHttpHeaders) =>
  portless("feat-x.kinbot.localhost", { host: "127.0.0.1:3780", origin: "https://feat-x.kinbot.localhost", ...extra });

test("Origin: another site, another local page and a proxy of someone else are refused", () => {
  const policy = { allowLoopback: true };
  assert.equal(sameOriginRequest(request(behindVite({ origin: "https://evil.example" })), policy), false);
  assert.equal(sameOriginRequest(request(behindVite({ origin: "https://other.localhost" })), policy), false);
  assert.equal(
    sameOriginRequest(request(behindVite({ origin: "https://feat-x.kinbot.localhost.evil.example" })), policy),
    false,
  );
  assert.equal(sameOriginRequest(request(behindVite({ "x-forwarded-for": "203.0.113.9" })), policy), false);
  assert.equal(sameOriginRequest(request(behindVite({ "cf-ray": "abc" })), policy), false);
  // The loopback rule is for an open dev setup; a gateway behind Access or a secondary profile keeps its own.
  assert.equal(sameOriginRequest(request(behindVite({})), { allowLoopback: false }), false);
});

test("Origin: forwarded headers from a peer that isn't the loopback are ignored", () => {
  const policy = { allowLoopback: true };
  const headers = portless("feat-x.kinbot.localhost", {
    host: "bot.example.com",
    origin: "https://feat-x.kinbot.localhost",
  });
  for (const peer of ["192.168.1.20", "203.0.113.9", "::ffff:192.168.1.20", ""])
    assert.equal(sameOriginRequest(request(headers, peer), policy), false, peer);
  // Without a socket nothing is known about the peer, so it is not trusted either.
  assert.equal(sameOriginRequest({ headers }, policy), false);
  // Same-origin by Host, the way it always worked, does not depend on any of this.
  assert.equal(
    sameOriginRequest(request({ host: "bot.example.com", origin: "https://bot.example.com" }, "203.0.113.9"), policy),
    true,
  );
});

test("this device only: a local name through the proxy is this device; a foreign host is not", () => {
  assert.equal(isLocalProfileRequest(request(portless("kinbot.localhost")), "personal", PORT), true);
  assert.equal(isLocalProfileRequest(request(portless("feat-x.kinbot.localhost:443")), "personal", PORT), true);
  // Unchanged: the loopback literals with this gateway's port, and nothing else.
  assert.equal(isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}` }), "personal", PORT), true);
  assert.equal(isLocalProfileRequest(request({ host: `localhost:${PORT + 1}` }), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request({ host: "bot.example.com" }), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request(portless("bot.example.com")), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request(portless("kinbot.localhost.evil.example")), "personal", PORT), false);
});

test("this device only: a tunnel or a LAN client through a local name is not this device", () => {
  for (const extra of [
    { "x-forwarded-for": "203.0.113.9" },
    { "cf-ray": "abc" },
    { "tailscale-user-login": "me@example.com" },
    { forwarded: "for=203.0.113.9" },
  ]) {
    assert.equal(
      isLocalProfileRequest(request(portless("kinbot.localhost", extra)), "personal", PORT),
      false,
      JSON.stringify(extra),
    );
  }
  // Unchanged: the same headers on a loopback host were refused before, and still are.
  assert.equal(
    isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}`, "x-forwarded-for": "203.0.113.9" }), "personal", PORT),
    false,
  );
  assert.equal(isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}`, "cf-ray": "abc" }), "personal", PORT), false);
});

test("this device only: a peer that isn't the loopback never is, whatever its headers say", () => {
  for (const peer of ["192.168.1.20", "203.0.113.9", "::ffff:192.168.1.20", "fe80::1"]) {
    assert.equal(isLocalProfileRequest(request(portless("kinbot.localhost"), peer), "personal", PORT), false, peer);
    assert.equal(isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}` }, peer), "personal", PORT), false, peer);
  }
});

test("a secondary profile keeps its own host: a local name is not enough", () => {
  assert.equal(isLocalProfileRequest(request({ host: `work.threebot.localhost:${PORT}` }), "work", PORT), true);
  assert.equal(isLocalProfileRequest(request(portless("kinbot.localhost")), "work", PORT), false);
});

test("providers: remote means a foreign peer, a foreign host or a tunnel, and a local name through the proxy is not", () => {
  assert.equal(requestIsRemote(request(portless("kinbot.localhost"))), false);
  assert.equal(requestIsRemote(request({ host: `127.0.0.1:${PORT}` })), false);
  assert.equal(requestIsRemote(request(portless("kinbot.localhost"), "192.168.1.20")), true);
  assert.equal(requestIsRemote(request(portless("bot.example.com"))), true);
  assert.equal(requestIsRemote(request(portless("kinbot.localhost", { "x-forwarded-for": "203.0.113.9" }))), true);
  assert.equal(requestIsRemote(request(portless("kinbot.localhost", { "cf-ray": "abc" }))), true);
  assert.equal(requestIsRemote(request({ host: `127.0.0.1:${PORT}`, "x-forwarded-for": "203.0.113.9" })), true);
});
