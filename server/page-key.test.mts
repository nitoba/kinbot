import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hashPageKey,
  mintTicket,
  newPageKey,
  presentedKey,
  presentedTicket,
  showsSecondSecret,
  TICKET_MS,
  ticketValid,
} from "./page-key.mts";

const key = newPageKey();
const req = (headers: Record<string, string>, { method = "GET", url = "/api/bots" } = {}) => ({ headers, method, url });

test("the key is read from its header, or from the protocols a WebSocket offers", () => {
  assert.equal(presentedKey(req({ "x-kinbot-key": key })), key);
  assert.equal(presentedKey(req({ "sec-websocket-protocol": `kinbot, kinbot-key.${key}` })), key);
  for (const bad of ["", "short", "has spaces in it here", "a".repeat(200), "kinbot-key."])
    assert.equal(presentedKey(req({ "x-kinbot-key": bad, "sec-websocket-protocol": bad })), null, bad);
  assert.notEqual(hashPageKey(key), key);
  assert.match(hashPageKey(key), /^[0-9a-f]{64}$/);
});

test("a ticket counts on reads only, and only where the browser asks by itself", () => {
  const url = "/api/push/badge.png?kinbot_ticket=t";
  assert.equal(presentedTicket(req({}, { url })), "t");
  assert.equal(presentedTicket(req({}, { url, method: "HEAD" })), "t");
  assert.equal(presentedTicket(req({}, { url, method: "POST" })), null);
  assert.equal(presentedTicket(req({ upgrade: "websocket" }, { url })), null);
  const photo = "a".repeat(64);
  for (const path of [
    "/api/bots/ana/avatar.png",
    "/api/bots/ana/badge.png",
    `/api/bots/ana/avatar/${photo}.png`,
    "/api/site-icon",
    "/api/thread-link",
    "/t3/api/preview-stream/download",
    "/t3/environments/mac/api/preview-stream/download",
    "/t3/environments/mac/api/device-hub/vendor/serve-sim/helper/F-1/stream.mjpeg",
  ])
    assert.equal(presentedTicket(req({}, { url: `${path}?kinbot_ticket=t` })), "t", path);
  for (const path of [
    "/api/vault/export.csv",
    "/api/vault/1?reveal=1",
    "/api/account/me",
    "/api/account/sign-out",
    "/api/settings",
    "/api/logout",
    "/api/session",
    "/api/profiles/lab/open",
    "/api/bots",
    "/api/bots/ana/export",
    "/api/bots/..%2fvault%2fexport.csv%3f/avatar.png",
    "/api/push/badge.png/../../vault/export.csv",
    "/t3/api/preview-stream/upload",
    "/t3/api/projects",
    "/t3/api/device-hub/vendor/serve-sim/helper/..%2f..%2fx/stream.mjpeg",
  ])
    assert.equal(
      presentedTicket(req({}, { url: `${path}${path.includes("?") ? "&" : "?"}kinbot_ticket=t` })),
      null,
      path,
    );
});

const HASH = hashPageKey(key);
const OTHER = hashPageKey(newPageKey());
const HOUR = 3600_000;

test("a ticket is good while the session has its key, until it ends, and can't be made without the secret", () => {
  const now = 1_000_000;
  const { ticket, lifeMs } = mintTicket("secret", HASH, now);
  assert.equal(
    ticketValid("secret", () => [OTHER, HASH], ticket, now),
    true,
  );
  assert.equal(
    ticketValid("secret", () => [OTHER], ticket, now),
    false,
    "another session's",
  );
  assert.equal(
    ticketValid("secret", () => [], ticket, now),
    false,
    "a session that ended",
  );
  assert.equal(
    ticketValid("other", () => [HASH], ticket, now),
    false,
  );
  assert.equal(
    ticketValid("", () => [HASH], mintTicket("", HASH, now).ticket, now),
    false,
    "no secret, no ticket",
  );
  assert.equal(
    ticketValid("secret", () => [HASH], ticket, now + lifeMs - 1),
    true,
  );
  assert.equal(
    ticketValid("secret", () => [HASH], ticket, now + lifeMs),
    false,
  );
  const [exp, signature] = ticket.split(".");
  assert.equal(
    ticketValid("secret", () => [HASH], `${Number(exp) + 1000}.${signature}`, now),
    false,
    "its end can't move",
  );
  assert.equal(
    ticketValid("secret", () => [HASH], null, now),
    false,
  );
});

test("the same key gets the same ticket for hours, so pictures keep their addresses, and it always has hours left", () => {
  const start = 10 * TICKET_MS;
  const first = mintTicket("secret", HASH, start);
  assert.equal(mintTicket("secret", HASH, start + 5 * HOUR).ticket, first.ticket);
  assert.notEqual(mintTicket("secret", HASH, start + 6 * HOUR).ticket, first.ticket);
  for (let at = start; at < start + TICKET_MS; at += HOUR / 4) {
    const { lifeMs, ticket } = mintTicket("secret", HASH, at);
    assert.ok(lifeMs >= 6 * HOUR && lifeMs <= TICKET_MS, String(lifeMs));
    assert.equal(
      ticketValid("secret", () => [HASH], ticket, at),
      true,
    );
  }
});

test("the second secret: the right key, or a ticket on a read", () => {
  const facts = { keyHashes: () => [HASH], ticketSecret: "secret", now: 5 };
  assert.equal(showsSecondSecret(req({ "x-kinbot-key": key }), facts), true);
  assert.equal(showsSecondSecret(req({ "x-kinbot-key": newPageKey() }), facts), false);
  assert.equal(showsSecondSecret(req({ "x-kinbot-key": HASH }), facts), false, "the hash is not the key");
  assert.equal(showsSecondSecret(req({}), facts), false, "the cookie alone");
  const { ticket } = mintTicket("secret", HASH, 5);
  const url = `/api/site-icon?domain=a.com&kinbot_ticket=${ticket}`;
  assert.equal(showsSecondSecret(req({}, { url }), facts), true);
  assert.equal(showsSecondSecret(req({}, { url, method: "PUT" }), facts), false);
  assert.equal(showsSecondSecret(req({}, { url: `/api/bots?kinbot_ticket=${ticket}` }), facts), false);
});
