// fork: names served by a portless proxy on this machine (issue #88): which hosts count as local, and which forwarded
// headers are believed. A request from a peer that isn't the loopback must stay what it was before.
import assert from "node:assert/strict";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import { test } from "node:test";
import { requestIsRemote } from "./fork-providers-routes.mts";
import {
  forwardedFromThisMachine,
  localHost,
  localName,
  loopbackPeer,
  ownName,
  viaLocalProxy,
} from "./fork-local-names.mts";
import { isLocalProfileRequest } from "./profiles.mts";
import { sameOriginRequest } from "./request-origin.mts";

const PORT = 3780;
const NAME = "feat-x.kinbot.localhost";
// The functions that read process.env (the gateway's own checks) see the name portless gave this process.
process.env.PORTLESS_URL = `https://${NAME}`;
delete process.env.PORTLESS_TLD;
const env = { PORTLESS_URL: `https://${NAME}` };

// What a portless proxy on this machine sends the gateway (measured with portless 0.19.0).
const portless = (name = NAME, extra: IncomingHttpHeaders = {}): IncomingHttpHeaders => ({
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
// portless -> Vite dev server -> gateway: Vite rewrites Host (changeOrigin) and writes X-Forwarded-Host itself.
const behindVite = (extra: IncomingHttpHeaders = {}) =>
  portless(NAME, { host: `127.0.0.1:${PORT}`, origin: `https://${NAME}`, ...extra });
const policy = { allowLoopback: true };

test("only this process's own name counts: the host of PORTLESS_URL, with or without a port", () => {
  for (const host of [NAME, `${NAME}:443`, NAME.toUpperCase(), ` ${NAME} `])
    assert.equal(localName(host, env), true, host);
  // Another *.localhost name is another page on this machine, not this app. So is every lookalike.
  for (const host of [
    "other.localhost",
    "kinbot.localhost",
    "localhost",
    `${NAME}.`,
    `${NAME}.evil.example`,
    `evil-${NAME}`,
    `x.${NAME}`,
    "127.0.0.1",
    "",
    undefined,
    "a b.localhost",
  ]) {
    assert.equal(localName(host, env), false, String(host));
  }
  assert.equal(localName(NAME, {}), false, "no PORTLESS_URL: no name");
});

test("PORTLESS_URL is believed only when its host ends in .localhost or in a TLD enabled by PORTLESS_TLD", () => {
  assert.equal(ownName({ PORTLESS_URL: "https://kinbot.localhost" }), "kinbot.localhost");
  assert.equal(ownName({ PORTLESS_URL: "http://r6.kinbot.localhost:1355/" }), "r6.kinbot.localhost");
  for (const PORTLESS_URL of [
    "https://bot.example.com",
    "https://localhost",
    "https://evil.localhost.example.com",
    "https://kinbot.localhost.",
    "https://kinbot.local",
    "ftp://kinbot.localhost",
    "https://u:p@kinbot.localhost",
    "https://127.0.0.1",
    "not a url",
    "",
  ]) {
    assert.equal(ownName({ PORTLESS_URL }), null, PORTLESS_URL);
  }
  // A custom TLD works when it is named on purpose, one label at least in front of it.
  assert.equal(ownName({ PORTLESS_URL: "https://kinbot.test", PORTLESS_TLD: "test" }), "kinbot.test");
  assert.equal(ownName({ PORTLESS_URL: "https://kinbot.test", PORTLESS_TLD: "localhost, .dev,test" }), "kinbot.test");
  assert.equal(ownName({ PORTLESS_URL: "https://kinbot.test" }), null);
  assert.equal(ownName({ PORTLESS_URL: "https://test", PORTLESS_TLD: "test" }), null);
  assert.equal(ownName({ PORTLESS_URL: "https://bot.example.com", PORTLESS_TLD: "test" }), null);
  assert.equal(localName("bot.example.com", { PORTLESS_URL: "https://bot.example.com" }), false);
});

test("loopback addresses: 127.0.0.0/8, ::1 and the mapped form, any case, and nothing else", () => {
  for (const address of ["127.0.0.1", "127.1.2.3", "127.255.255.255", "::1", "::ffff:127.0.0.1", "::FFFF:127.0.0.1"])
    assert.equal(loopbackPeer(address), true, address);
  for (const address of [
    "127.999.999.999",
    "127.0.0.256",
    "127.0.0",
    "127.0.0.1.5",
    "1127.0.0.1",
    "::2",
    "::ffff:192.168.1.20",
    "::ffff:7f00:1",
    "100.64.0.1",
    "192.168.1.20",
    "fe80::1",
    "",
    undefined,
  ]) {
    assert.equal(loopbackPeer(address), false, String(address));
  }
});

test("loopback literals and the own name are local hosts; foreign hosts are not", () => {
  for (const host of ["127.0.0.1:3780", "localhost:3780", "[::1]:3780", NAME])
    assert.equal(localHost(host, env), true, host);
  for (const host of [
    "bot.example.com",
    "192.168.1.20:3780",
    `${NAME}.evil.example`,
    "other.localhost",
    "kinbot.example.ts.net",
    undefined,
  ])
    assert.equal(localHost(host, env), false, String(host));
});

test("forwarding headers from a proxy on this machine are believed, and no headers is fine", () => {
  assert.equal(forwardedFromThisMachine({}, env), true);
  assert.equal(forwardedFromThisMachine(portless(), env), true);
  assert.equal(
    forwardedFromThisMachine(
      portless(NAME, { "x-forwarded-for": "127.0.0.1, ::ffff:127.0.0.1, ::FFFF:127.0.0.1" }),
      env,
    ),
    true,
  );
});

test("forwarding headers that name another machine, a tunnel or a proxy of someone else are not", () => {
  for (const extra of [
    { "x-forwarded-for": "203.0.113.9" },
    { "x-forwarded-for": "::1, 203.0.113.9" },
    { "x-forwarded-for": "127.999.999.999" },
    { "x-forwarded-for": "127.0.0.1:5000" },
    { "x-forwarded-for": "192.168.1.20" },
    { "x-forwarded-for": "100.101.102.103" },
    { "x-forwarded-host": "bot.example.com" },
    { "x-forwarded-host": `${NAME}, bot.example.com` },
    { "x-forwarded-proto": "gopher" },
    { forwarded: "for=203.0.113.9" },
    { "cf-ray": "abc" },
    { "cf-connecting-ip": "203.0.113.9" },
    { "tailscale-user-login": "me@example.com" },
    { "tailscale-funnel-request": "?1" },
    { "x-real-ip": "203.0.113.9" },
  ])
    assert.equal(forwardedFromThisMachine(portless(NAME, extra), env), false, JSON.stringify(extra));
});

test("the exact portless shape needs loopback hops and the own name in X-Forwarded-Host; a lone header is not it", () => {
  assert.equal(viaLocalProxy(portless(), env), true);
  assert.equal(viaLocalProxy(portless(NAME, { "x-forwarded-for": "::1, 127.0.0.1" }), env), true);
  assert.equal(viaLocalProxy({ "x-forwarded-proto": "https" }, env), false);
  assert.equal(viaLocalProxy({ "x-forwarded-for": "::1" }, env), false);
  assert.equal(viaLocalProxy({ "x-forwarded-host": NAME }, env), false);
  assert.equal(viaLocalProxy(portless("other.localhost"), env), false, "another local page's name is not ours");
  assert.equal(viaLocalProxy(portless(NAME, { "x-forwarded-host": "127.0.0.1:5180" }), env), false);
  assert.equal(viaLocalProxy({}, env), false);
});

test("Origin: the page behind a local portless proxy is the app's own, whatever the dev server did to Host", () => {
  assert.equal(sameOriginRequest(request(portless(NAME, { origin: `https://${NAME}` })), policy), true);
  assert.equal(sameOriginRequest(request(behindVite()), policy), true);
});

test("Origin: another *.localhost page that writes X-Forwarded-Host itself is refused", () => {
  // The blocker: portless keeps a client's X-Forwarded-Host, and Vite's default CORS lets https://evil.localhost send it.
  const forged = behindVite({ origin: "https://evil.localhost", "x-forwarded-host": "evil.localhost" });
  assert.equal(sameOriginRequest(request(forged), policy), false);
  // Forging the gateway's own name doesn't help: the Origin is still another page's.
  assert.equal(
    sameOriginRequest(request(behindVite({ origin: "https://evil.localhost", "x-forwarded-host": NAME })), policy),
    false,
  );
  // A forged value on a name the gateway doesn't know, even with a matching Origin.
  assert.equal(
    sameOriginRequest(
      request(behindVite({ origin: "https://other.localhost", "x-forwarded-host": "other.localhost" })),
      policy,
    ),
    false,
  );
  assert.equal(
    sameOriginRequest(
      request(behindVite({ origin: "https://other.localhost", "x-forwarded-host": "other.localhost, " + NAME })),
      policy,
    ),
    false,
  );
  // With no PORTLESS_URL at all (a plain gateway) there is no such name, so nothing passes this way.
  const kept = process.env.PORTLESS_URL;
  delete process.env.PORTLESS_URL;
  try {
    assert.equal(
      sameOriginRequest(
        request(behindVite({ origin: "https://evil.localhost", "x-forwarded-host": "evil.localhost" })),
        policy,
      ),
      false,
    );
    assert.equal(sameOriginRequest(request(behindVite()), policy), false);
  } finally {
    process.env.PORTLESS_URL = kept;
  }
});

test("Origin: the own name on another port or scheme is another page, whatever X-Forwarded-Host says", () => {
  // A page on another local server at the same name and port 9000 can't match by also writing that port in the header.
  const otherPort = behindVite({ origin: `http://${NAME}:9000`, "x-forwarded-host": `${NAME}:9000` });
  assert.equal(sameOriginRequest(request(otherPort), policy), false);
  assert.equal(sameOriginRequest(request(behindVite({ origin: `http://${NAME}` })), policy), false);
  assert.equal(sameOriginRequest(request(behindVite({ origin: `https://${NAME}:8443` })), policy), false);
  assert.equal(sameOriginRequest(request(behindVite()), policy), true);
});

test("Origin: other sites, lookalikes, odd Origin values and a proxy of someone else are refused", () => {
  for (const origin of [
    "https://evil.example",
    "https://other.localhost",
    `https://${NAME}.evil.example`,
    `https://${NAME}.`,
    `https://${NAME}:8443`,
    `https://${NAME}, https://evil.localhost`, // a duplicate Origin, joined
    `https://evil.localhost, https://${NAME}`,
    "null",
    "",
  ]) {
    assert.equal(sameOriginRequest(request(behindVite({ origin })), policy), false, origin);
  }
  assert.equal(sameOriginRequest(request(behindVite({ "x-forwarded-for": "203.0.113.9" })), policy), false);
  assert.equal(sameOriginRequest(request(behindVite({ "cf-ray": "abc" })), policy), false);
  // The loopback rule is for an open dev setup; a gateway behind Access or a secondary profile keeps its own.
  assert.equal(sameOriginRequest(request(behindVite()), { allowLoopback: false }), false);
});

test("Origin: forwarded headers from a peer that isn't the loopback are ignored", () => {
  const headers = behindVite({ host: "bot.example.com" });
  for (const peer of ["192.168.1.20", "203.0.113.9", "::ffff:192.168.1.20", "127.999.999.999", ""])
    assert.equal(sameOriginRequest(request(headers, peer), policy), false, peer);
  // Without a socket nothing is known about the peer, so it is not trusted either.
  assert.equal(sameOriginRequest({ headers }, policy), false);
  // Same-origin by Host, the way it always worked, does not depend on any of this.
  assert.equal(
    sameOriginRequest(request({ host: "bot.example.com", origin: "https://bot.example.com" }, "203.0.113.9"), policy),
    true,
  );
});

test("this device only: the own name through the proxy is this device; a foreign host is not", () => {
  assert.equal(isLocalProfileRequest(request(portless()), "personal", PORT), true);
  assert.equal(isLocalProfileRequest(request(portless(`${NAME}:443`)), "personal", PORT), true);
  assert.equal(
    isLocalProfileRequest(request(portless(NAME, { host: `127.0.0.1:${PORT}` })), "personal", PORT),
    true,
    "behind Vite",
  );
  // Unchanged: the loopback literals with this gateway's port, and nothing else.
  assert.equal(isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}` }), "personal", PORT), true);
  assert.equal(isLocalProfileRequest(request({ host: `localhost:${PORT + 1}` }), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request({ host: "bot.example.com" }), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request(portless("bot.example.com")), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request(portless("other.localhost")), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request(portless(`${NAME}.evil.example`)), "personal", PORT), false);
});

test("this device only: a header that isn't the exact portless shape is refused as before", () => {
  // L2: a lone X-Forwarded-Proto was refused before this change, and still is, on a loopback host and on the own name.
  assert.equal(
    isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}`, "x-forwarded-proto": "https" }), "personal", PORT),
    false,
  );
  assert.equal(isLocalProfileRequest(request({ host: NAME, "x-forwarded-proto": "https" }), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request({ host: NAME, "x-forwarded-for": "::1" }), "personal", PORT), false);
  assert.equal(isLocalProfileRequest(request({ host: NAME, "x-forwarded-host": NAME }), "personal", PORT), false);
  assert.equal(
    isLocalProfileRequest(
      request({ host: `127.0.0.1:${PORT}`, "x-forwarded-for": "::1", "x-forwarded-proto": "https" }),
      "personal",
      PORT,
    ),
    false,
  );
  // The name in X-Forwarded-Host must be this process's own.
  assert.equal(
    isLocalProfileRequest(request(portless(NAME, { "x-forwarded-host": "other.localhost" })), "personal", PORT),
    false,
  );
  assert.equal(
    isLocalProfileRequest(request(portless(NAME, { "x-forwarded-host": "127.0.0.1:5180" })), "personal", PORT),
    false,
  );
});

test("this device only: a tunnel or a LAN client through the own name is not this device", () => {
  for (const extra of [
    { "x-forwarded-for": "203.0.113.9" },
    { "x-forwarded-for": "100.101.102.103" },
    { "cf-ray": "abc" },
    { "cf-connecting-ip": "203.0.113.9" },
    { "tailscale-user-login": "me@example.com" },
    { forwarded: "for=203.0.113.9" },
  ]) {
    assert.equal(isLocalProfileRequest(request(portless(NAME, extra)), "personal", PORT), false, JSON.stringify(extra));
  }
  // Unchanged: the same headers on a loopback host were refused before, and still are.
  assert.equal(
    isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}`, "x-forwarded-for": "203.0.113.9" }), "personal", PORT),
    false,
  );
  assert.equal(isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}`, "cf-ray": "abc" }), "personal", PORT), false);
});

test("this device only: a peer that isn't the loopback never is, whatever its headers say", () => {
  for (const peer of ["192.168.1.20", "203.0.113.9", "::ffff:192.168.1.20", "fe80::1", "127.999.999.999"]) {
    assert.equal(isLocalProfileRequest(request(portless(), peer), "personal", PORT), false, peer);
    assert.equal(isLocalProfileRequest(request({ host: `127.0.0.1:${PORT}` }, peer), "personal", PORT), false, peer);
  }
});

test("a secondary profile keeps its own host: the own name is not enough", () => {
  assert.equal(isLocalProfileRequest(request({ host: `work.threebot.localhost:${PORT}` }), "work", PORT), true);
  assert.equal(isLocalProfileRequest(request(portless()), "work", PORT), false);
});

test("providers: the own name through the proxy is local; a foreign peer, host or tunnel is remote", () => {
  assert.equal(requestIsRemote(request(portless())), false);
  assert.equal(requestIsRemote(request(behindVite())), false);
  assert.equal(requestIsRemote(request({ host: `127.0.0.1:${PORT}` })), false);
  assert.equal(requestIsRemote(request(portless(), "192.168.1.20")), true);
  assert.equal(requestIsRemote(request(portless(), "127.999.999.999")), true);
  assert.equal(requestIsRemote(request(portless("bot.example.com"))), true);
  assert.equal(requestIsRemote(request(portless("other.localhost"))), true);
  assert.equal(requestIsRemote(request(portless(NAME, { "x-forwarded-for": "203.0.113.9" }))), true);
  assert.equal(requestIsRemote(request(portless(NAME, { "cf-ray": "abc" }))), true);
  assert.equal(requestIsRemote(request({ host: `127.0.0.1:${PORT}`, "x-forwarded-for": "203.0.113.9" })), true);
  // Not the portless shape: a bare X-Forwarded-For or -Host on a loopback host was remote before, and is.
  assert.equal(requestIsRemote(request({ host: `127.0.0.1:${PORT}`, "x-forwarded-for": "::1" })), true);
  assert.equal(requestIsRemote(request({ host: NAME, "x-forwarded-host": NAME })), true);
});

test("edge cases that must stay remote: Tailscale serve, cloudflared, a trailing dot, another case of the same name", () => {
  // `tailscale serve`: a tailnet client's address, the tailnet name as Host, and the login header.
  const tailscale = {
    host: "kinbot.tail1234.ts.net",
    "x-forwarded-for": "100.101.102.103",
    "x-forwarded-host": "kinbot.tail1234.ts.net",
    "x-forwarded-proto": "https",
    "tailscale-user-login": "me@example.com",
    origin: "https://kinbot.tail1234.ts.net",
  };
  assert.equal(requestIsRemote(request(tailscale)), true);
  assert.equal(isLocalProfileRequest(request(tailscale), "personal", PORT), false);
  assert.equal(viaLocalProxy(tailscale, env), false);
  // The same without the login header (Funnel, or a serve that doesn't set it).
  const bare = { ...tailscale, "tailscale-user-login": undefined };
  assert.equal(requestIsRemote(request(bare)), true);
  assert.equal(isLocalProfileRequest(request(bare), "personal", PORT), false);
  // cloudflared with `httpHostHeader` set to the local name: the Host looks local, the cf-* headers say it isn't.
  const cloudflared = {
    host: NAME,
    origin: `https://${NAME}`,
    "cf-ray": "8a1b2c3d4e5f-GRU",
    "cf-connecting-ip": "203.0.113.9",
    "x-forwarded-for": "203.0.113.9",
    "x-forwarded-proto": "https",
  };
  for (const headers of [
    cloudflared,
    { ...cloudflared, "x-forwarded-for": undefined },
    { host: NAME, "cf-ray": "abc" },
  ]) {
    assert.equal(requestIsRemote(request(headers)), true, JSON.stringify(headers));
    assert.equal(isLocalProfileRequest(request(headers), "personal", PORT), false, JSON.stringify(headers));
    assert.equal(
      sameOriginRequest(request(headers), policy),
      true,
      "Host equals Origin, as always; the request is still not this device",
    );
  }
  assert.equal(
    sameOriginRequest(
      request({
        ...cloudflared,
        origin: "https://evil.localhost",
        host: "127.0.0.1:3780",
        "x-forwarded-host": "evil.localhost",
      }),
      policy,
    ),
    false,
  );
  // A trailing dot is another name; upper case is the same one (DNS is case-insensitive).
  assert.equal(requestIsRemote(request(portless(`${NAME}.`))), true);
  assert.equal(isLocalProfileRequest(request(portless(`${NAME}.`)), "personal", PORT), false);
  assert.equal(requestIsRemote(request(portless(NAME.toUpperCase()))), false);
  // An IPv6 hop in upper case that is not loopback.
  assert.equal(requestIsRemote(request(portless(NAME, { "x-forwarded-for": "::FFFF:C0A8:0101" }))), true);
  assert.equal(requestIsRemote(request(portless(NAME, { "x-forwarded-for": "FE80::1" }))), true);
});
