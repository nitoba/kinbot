// fork: where a sign-in comes back to (issue #72). The page's `Host` is the person's address, and it counts only when it is one of the origins
// Kinbot is set up on: a request that names another host never gets a return address, so a code can't be sent somewhere else.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  callbackUrl,
  configuredReturnOrigins,
  returnAddressFor,
  type AccessFacts,
  type ReturnCandidate,
} from "./fork-oauth-return.mts";

const ACCESS: AccessFacts = {
  tailscale: {
    url: "https://kinbot.tail8c2e.ts.net",
    serving: true,
    service: { url: "https://svc-kinbot.tail8c2e.ts.net", serving: true },
  },
  tunnel: { url: "https://quiet-river-1234.trycloudflare.com" },
};
const configured = configuredReturnOrigins({ access: ACCESS });
const host = (value: string, more: Record<string, string> = {}) => ({ headers: { host: value, ...more } });

test("the configured origins are the ways in that are up, each with its name", () => {
  assert.deepEqual(configured, [
    { origin: "https://kinbot.tail8c2e.ts.net", via: "tailscale" },
    { origin: "https://svc-kinbot.tail8c2e.ts.net", via: "tailscale-service" },
    { origin: "https://quiet-river-1234.trycloudflare.com", via: "cloudflare" },
  ]);
});

test("a route that isn't being served, plain http, and a landing-only public port are not somewhere to come back to", () => {
  const down = configuredReturnOrigins({ access: { tailscale: { url: "https://a.ts.net", serving: false } } });
  assert.deepEqual(down, []);
  assert.deepEqual(
    configuredReturnOrigins({ appUrl: "http://kinbot.example", allowedOrigins: ["http://x.example"] }),
    [],
  );
  assert.deepEqual(
    configuredReturnOrigins({ access: ACCESS, appUrl: "https://kinbot.example/app?x=1", landingOnly: true }).map(
      (entry) => entry.via,
    ),
    ["tailscale", "tailscale-service"],
  );
  assert.deepEqual(
    configuredReturnOrigins({
      appUrl: "https://kinbot.example/app?x=1",
      allowedOrigins: ["https://other.example", "https://kinbot.example"],
    }),
    [
      { origin: "https://kinbot.example", via: "app-url" },
      { origin: "https://other.example", via: "allowed-origin" },
    ],
  );
});

test("the page's own address is the return address, over Tailscale and over Cloudflare", () => {
  assert.deepEqual(returnAddressFor(host("kinbot.tail8c2e.ts.net"), { configured, isRemote: true }), {
    kind: "remote",
    origin: "https://kinbot.tail8c2e.ts.net",
    host: "kinbot.tail8c2e.ts.net",
    via: "tailscale",
  });
  const cloudflare = returnAddressFor(host("Quiet-River-1234.trycloudflare.com"), { configured, isRemote: true });
  assert.equal(cloudflare.kind === "remote" && cloudflare.via, "cloudflare");
  assert.equal(callbackUrl("https://kinbot.tail8c2e.ts.net"), "https://kinbot.tail8c2e.ts.net/oauth/callback");
});

test("the default port in a Host is the same address", () => {
  assert.equal(returnAddressFor(host("kinbot.tail8c2e.ts.net:443"), { configured, isRemote: true }).kind, "remote");
});

test("a spoofed Host never gets a return address", () => {
  const spoofed = [
    "evil.example",
    "kinbot.tail8c2e.ts.net.evil.example",
    "evil.example/kinbot.tail8c2e.ts.net",
    "kinbot.tail8c2e.ts.net@evil.example",
    "evil.example@kinbot.tail8c2e.ts.net",
    "kinbot.tail8c2e.ts.net:8443", // another port is another origin
    "kinbot.tail8c2e.ts.net, evil.example",
    "kinbot.tail8c2e.ts.net evil.example",
    "localhost:3780",
    "127.0.0.1:3780",
    "[::1]:3780",
    "",
  ];
  for (const value of spoofed)
    assert.deepEqual(
      returnAddressFor(host(value), { configured, isRemote: true }),
      { kind: "none", reason: "unlisted-address" },
      value,
    );
  assert.deepEqual(returnAddressFor({ headers: {} }, { configured, isRemote: true }), {
    kind: "none",
    reason: "unlisted-address",
  });
});

test("a forwarded host, a Forwarded header and an Origin are never read", () => {
  const request = host("evil.example", {
    "x-forwarded-host": "kinbot.tail8c2e.ts.net",
    forwarded: "host=kinbot.tail8c2e.ts.net",
    origin: "https://kinbot.tail8c2e.ts.net",
  });
  assert.equal(returnAddressFor(request, { configured, isRemote: true }).kind, "none");
  // And the other way: a real Host with a forged forwarded one still comes back to the real one.
  const forged = host("kinbot.tail8c2e.ts.net", { "x-forwarded-host": "evil.example" });
  const answer = returnAddressFor(forged, { configured, isRemote: true });
  assert.equal(answer.kind === "remote" && answer.origin, "https://kinbot.tail8c2e.ts.net");
});

test("with no remote access set up, a remote request is told so; this computer keeps T3's own sign-in", () => {
  assert.deepEqual(returnAddressFor(host("192.168.1.20:3780"), { configured: [], isRemote: true }), {
    kind: "none",
    reason: "no-remote-access",
  });
  assert.deepEqual(returnAddressFor(host("localhost:3780"), { configured, isRemote: false }), { kind: "local" });
});

test("an origin list can be given as is", () => {
  const list: ReturnCandidate[] = [{ origin: "https://kinbot.example", via: "app-url" }];
  assert.equal(returnAddressFor(host("kinbot.example"), { configured: list, isRemote: true }).kind, "remote");
});
