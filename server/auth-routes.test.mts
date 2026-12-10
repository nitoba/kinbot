import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createAuthRoutes } from "./routes/auth.mts";

const PASSWORD = "correct horse";
const sign = (value: string) => createHmac("sha256", "test-secret").update(value).digest("hex");

function setup({ isolated = false, slowBody = false } = {}) {
  const routes = createAuthRoutes({
    isolated: () => isolated,
    cookieName: "bot_session",
    makeSession: () => "session",
    pageKey: (session) => `key-of-${session}`,
    sign,
    passwordRequired: async () => true,
    passwordMatches: async (password) => password === PASSWORD,
    authed: async () => false,
    hasAccess: false,
    readBody: async (req) => {
      // A body that arrives later, so requests sent together are all past the lockout check before any is answered.
      if (slowBody) await new Promise((resolve) => setTimeout(resolve, 5));
      return (req as unknown as { body: unknown }).body;
    },
    send: (res, status, _body, headers = {}) => {
      Object.assign(res, { status, headers });
    },
    isHttps: () => false,
  });
  /** Posts a login from `peer` (the socket address) with optional headers; returns status and set-cookie. */
  async function login(peer: string, password: string, headers: Record<string, string> = {}) {
    const req = {
      method: "POST",
      headers,
      socket: { remoteAddress: peer },
      body: { password },
    } as unknown as IncomingMessage;
    const res = {} as ServerResponse & { status: number; headers: Record<string, string | string[]> };
    assert.equal(await routes.handle(req, res, new URL("http://gateway/api/login")), true);
    return {
      status: res.status,
      cookies: [res.headers["set-cookie"] ?? []].flat(),
      pageKey: res.headers["x-kinbot-key"],
    };
  }
  /** The device cookie another route (the password change, turning isolation on) hands out with its new session. */
  const issuedDevice = (peer = "127.0.0.1") =>
    routes.deviceCookie({ headers: {}, socket: { remoteAddress: peer } } as unknown as IncomingMessage).split(";")[0];
  return { login, issuedDevice };
}

async function statuses(n: number, attempt: (i: number) => Promise<{ status: number }>) {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push((await attempt(i)).status);
  return out;
}
const LOCKED = [...Array(5).fill(401), ...Array(7).fill(429)];

test("a client that is not a local proxy cannot dodge the lockout by rotating X-Forwarded-For", async () => {
  const { login } = setup();
  assert.deepEqual(
    await statuses(12, (i) => login("192.0.2.10", "wrong", { "x-forwarded-for": `10.0.0.${i}` })),
    LOCKED,
  );
  // Its own correct password is locked out too, whatever header it sends.
  assert.equal((await login("192.0.2.10", PASSWORD, { "x-forwarded-for": "10.9.9.9" })).status, 429);
  // A different peer is unaffected.
  assert.equal((await login("192.0.2.11", PASSWORD)).status, 200);
});

test("behind a proxy on this machine, each forwarded client gets its own lockout", async () => {
  const { login } = setup();
  // cloudflared / tailscale serve connect from loopback and append the real client as the last hop.
  // An attacker can prepend entries, but not change the last one.
  assert.deepEqual(
    await statuses(12, (i) => login("127.0.0.1", "wrong", { "x-forwarded-for": `10.0.0.${i}, 203.0.113.5` })),
    LOCKED,
  );
  assert.equal((await login("::ffff:127.0.0.1", "wrong", { "x-forwarded-for": "203.0.113.5" })).status, 429);
  // Another real client behind the same proxy still gets in.
  assert.equal((await login("127.0.0.1", PASSWORD, { "x-forwarded-for": "198.51.100.20" })).status, 200);
  assert.equal((await login("::1", PASSWORD, { "x-forwarded-for": "198.51.100.21" })).status, 200);
  // A local request with no header (a browser on this machine) is keyed on loopback, separately.
  assert.equal((await login("127.0.0.1", PASSWORD)).status, 200);
});

test("localhost's two addresses are one client, with one count", async () => {
  const { login } = setup();
  const tries = ["127.0.0.1", "::1", "::ffff:127.0.0.1", "127.0.0.1", "::1", "127.0.0.1", "::1"];
  const answers: number[] = [];
  for (const address of tries) answers.push((await login(address, "wrong")).status);
  assert.deepEqual(answers, [401, 401, 401, 401, 401, 429, 429]);
});

test("one client cannot lock a known device out of a key they share", async () => {
  const { login } = setup();
  // A device signs in once and keeps the device cookie it is given.
  const first = await login("127.0.0.1", PASSWORD);
  assert.equal(first.status, 200);
  const device = first.cookies.map((c) => c.split(";")[0]).find((c) => c.startsWith("bot_device="));
  assert.ok(device, "a successful login sets a device cookie");
  // Someone else behind the same header-less proxy burns the shared key's attempts.
  assert.deepEqual(await statuses(12, () => login("127.0.0.1", "wrong")), LOCKED);
  // The known device still signs in with the right password.
  assert.equal((await login("127.0.0.1", PASSWORD, { cookie: `other=1; ${device}` })).status, 200);
  // A forged or tampered device cookie counts as no cookie.
  assert.equal((await login("127.0.0.1", PASSWORD, { cookie: "bot_device=d1.abc.0000" })).status, 429);
  assert.equal((await login("127.0.0.1", PASSWORD, { cookie: `${device}x` })).status, 429);
  // A session-signed value is not a device cookie, and a device cookie's signature is not a session's.
  const sessionValue = `v1.${Date.now() + 1e9}`;
  assert.equal(
    (await login("127.0.0.1", PASSWORD, { cookie: `bot_device=${sessionValue}.${sign(sessionValue)}` })).status,
    429,
  );
  const [id, sig] = [
    device.slice("bot_device=".length, device.lastIndexOf(".")),
    device.slice(device.lastIndexOf(".") + 1),
  ];
  assert.notEqual(sig, sign(id));
  // A device's wrong guesses lock only that device, not the shared key's other known devices.
  const other = (await login("127.0.0.2", PASSWORD)).cookies
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("bot_device="))!;
  assert.deepEqual(await statuses(12, () => login("127.0.0.1", "wrong", { cookie: device })), LOCKED);
  assert.equal((await login("127.0.0.1", PASSWORD, { cookie: other })).status, 200);
});

test("while bots are isolated, a process on this computer can't dodge the lockout with X-Forwarded-For", async () => {
  const { login } = setup({ isolated: true });
  // A bot's process connects to the loopback and names a new client each time, from any 127.x address.
  assert.deepEqual(
    await statuses(12, (i) => login(`127.0.0.${(i % 3) + 1}`, "wrong", { "x-forwarded-for": `10.0.0.${i}` })),
    LOCKED,
  );
  assert.equal((await login("::1", PASSWORD, { "x-forwarded-for": "198.51.100.20" })).status, 429);
  // A device that signed in before still gets in.
  const { login: before } = setup({ isolated: true });
  const device = (await before("127.0.0.1", PASSWORD)).cookies
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("bot_device="))!;
  await statuses(6, () => before("127.0.0.1", "wrong"));
  assert.equal((await before("127.0.0.1", PASSWORD, { cookie: device })).status, 200);
});

test("all clients without a device cookie share a cap per window; a known device isn't held by it", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { login } = setup();
  // Thirty clients, each under its own limit, use up the shared count.
  const capped = await statuses(31, (i) => login(`192.0.2.${i}`, "wrong"));
  assert.deepEqual(capped, [...Array(30).fill(401), 429]);
  assert.equal((await login("198.51.100.7", PASSWORD)).status, 429, "a new client waits too");
  // A device that signed in earlier isn't counted or held.
  t.mock.timers.setTime(1_000_000 + 16 * 60 * 1000);
  const device = (await login("198.51.100.8", PASSWORD)).cookies
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("bot_device="))!;
  await statuses(30, (i) => login(`203.0.113.${i}`, "wrong"));
  assert.equal((await login("203.0.113.200", PASSWORD)).status, 429);
  assert.equal((await login("203.0.113.200", PASSWORD, { cookie: device })).status, 200);
  // It isn't permanent: the window ends and a new client signs in.
  t.mock.timers.setTime(1_000_000 + 32 * 60 * 1000);
  assert.equal((await login("198.51.100.9", PASSWORD)).status, 200);
});

test("wrong passwords sent all at once count before any is checked, for one client and across clients", async () => {
  const { login } = setup({ slowBody: true });
  const one = await Promise.all(Array.from({ length: 12 }, () => login("192.0.2.10", "wrong")));
  assert.deepEqual(one.map((r) => r.status).toSorted(), LOCKED);
  const many = await Promise.all(Array.from({ length: 40 }, (_, i) => login(`198.51.100.${i}`, "wrong")));
  assert.equal(many.filter((r) => r.status === 401).length, 30 - 5, "the 5 from the first client count toward 30");
  assert.equal(many.filter((r) => r.status === 429).length, 15);
});

test("a right password sent with a burst gets its count back", async () => {
  const { login } = setup({ slowBody: true });
  const [right] = await Promise.all([
    login("192.0.2.20", PASSWORD),
    ...Array.from({ length: 3 }, () => login("192.0.2.20", "wrong")),
  ]);
  assert.equal(right.status, 200);
  // Its own reservation was taken back: 30 more clients, one wrong password each, reach the cap exactly.
  const { login: fresh } = setup({ slowBody: true });
  await fresh("192.0.2.30", PASSWORD);
  const after = await Promise.all(Array.from({ length: 31 }, (_, i) => fresh(`203.0.113.${i}`, "wrong")));
  assert.equal(after.filter((r) => r.status === 401).length, 30);
});

test("a device cookie handed out with a new password keeps the browser past the shared cap (isolation off)", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { login, issuedDevice } = setup();
  // The password was just changed in this browser; it got a new session and a device cookie with it.
  const device = issuedDevice();
  // Through the tunnel, someone with many addresses spends the shared count.
  await statuses(31, (i) => login("127.0.0.1", "wrong", { "x-forwarded-for": `192.0.2.${i}` }));
  assert.equal((await login("127.0.0.1", PASSWORD, { "x-forwarded-for": "198.51.100.1" })).status, 429);
  assert.equal((await login("127.0.0.1", PASSWORD, { "x-forwarded-for": "198.51.100.1", cookie: device })).status, 200);
});

test("while bots are isolated, a phone through tailscale serve keeps its device past a bot's loopback failures", async () => {
  const { login, issuedDevice } = setup({ isolated: true });
  // Turning isolation on handed the phone a new session and device cookie.
  const phone = issuedDevice();
  await statuses(5, () => login("127.0.0.1", "wrong"));
  assert.equal((await login("127.0.0.1", PASSWORD, { "x-forwarded-for": "100.64.0.5" })).status, 429);
  assert.equal((await login("127.0.0.1", PASSWORD, { "x-forwarded-for": "100.64.0.5", cookie: phone })).status, 200);
});

test("(#245) a right password answers the page's key for its session in a header, never in a cookie", async () => {
  const { login } = setup();
  const answer = await login("203.0.113.9", PASSWORD);
  assert.equal(answer.status, 200);
  assert.equal(answer.pageKey, "key-of-session");
  assert.ok(answer.cookies.every((cookie) => !cookie.includes("key-of-session")));
  assert.equal((await login("203.0.113.9", "wrong")).pageKey, undefined);
});
