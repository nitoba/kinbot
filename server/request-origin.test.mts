import assert from "node:assert/strict";
import { test } from "node:test";
import { allowedOrigins, sameOriginRequest } from "./request-origin.mts";

const request = (headers: Record<string, string>) => ({ headers: { host: "bot.swk.tools", ...headers } });

test("the app's own pages are allowed", () => {
  assert.equal(sameOriginRequest(request({ origin: "https://bot.swk.tools" })), true);
});

test("other websites are refused, including lookalikes and opaque origins", () => {
  for (const origin of [
    "https://example.com",
    "https://bot.swk.tools.evil.example",
    "https://evil.example/bot.swk.tools",
    "null",
    "file://",
    "",
  ]) {
    assert.equal(sameOriginRequest(request({ origin })), false, origin);
  }
});

test("a browser request marked cross-site is refused even without an Origin", () => {
  assert.equal(sameOriginRequest(request({ "sec-fetch-site": "cross-site" })), false);
  assert.equal(sameOriginRequest(request({ "sec-fetch-site": "same-origin" })), true);
});

test("non-browser clients send no Origin and still depend on their credential", () => {
  assert.equal(sameOriginRequest(request({})), true);
});

test("loopback only passes in an open dev setup, and only on this app's own port", () => {
  const local = (headers: Record<string, string>, peer = "127.0.0.1") => ({
    headers: { host: "127.0.0.1:3780", ...headers },
    socket: { remoteAddress: peer },
  });
  assert.equal(sameOriginRequest(request({ origin: "http://localhost:5173" })), false);
  assert.equal(sameOriginRequest(local({ origin: "http://localhost:3780" }), { allowLoopback: true }), true);
  assert.equal(sameOriginRequest(local({ origin: "http://localhost.evil.example" }), { allowLoopback: true }), false);
  // (#245) A page a bot serves on another port of the same host gets this app's cookie: its WebSocket and posts are refused.
  for (const origin of ["http://localhost:5173", "http://127.0.0.1:5173", "http://127.0.0.1", "http://[::1]:8080"])
    assert.equal(sameOriginRequest(local({ origin }), { allowLoopback: true }), false, origin);
  // The dev server's proxy says which address the browser used; only from this computer.
  const viaDev = { origin: "http://localhost:5180", "x-forwarded-host": "localhost:5180" };
  assert.equal(sameOriginRequest(local(viaDev), { allowLoopback: true }), true);
  assert.equal(sameOriginRequest(local(viaDev, "203.0.113.9"), { allowLoopback: true }), false);
  assert.equal(
    sameOriginRequest(local({ ...viaDev, "x-forwarded-host": "localhost:5173" }), { allowLoopback: true }),
    false,
  );
});

test("extra origins are explicit", () => {
  const allowed = allowedOrigins({ ALLOWED_ORIGINS: "https://app.example, https://two.example" });
  assert.equal(sameOriginRequest(request({ origin: "https://two.example" }), { allowed }), true);
  assert.equal(sameOriginRequest(request({ origin: "https://three.example" }), { allowed }), false);
  assert.equal(allowedOrigins({}).size, 0);
});
