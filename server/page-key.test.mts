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

test("a ticket counts on reads only: never on a write or a WebSocket", () => {
  const url = "/api/push/badge.png?kinbot_ticket=t";
  assert.equal(presentedTicket(req({}, { url })), "t");
  assert.equal(presentedTicket(req({}, { url, method: "HEAD" })), "t");
  assert.equal(presentedTicket(req({}, { url, method: "POST" })), null);
  assert.equal(presentedTicket(req({ upgrade: "websocket" }, { url })), null);
});

test("a ticket is good for its session, until it ends, and can't be made without the secret", () => {
  const now = 1_000_000;
  const ticket = mintTicket("secret", "session-1", now);
  assert.equal(ticketValid("secret", "session-1", ticket, now), true);
  assert.equal(ticketValid("secret", "session-2", ticket, now), false);
  assert.equal(ticketValid("other", "session-1", ticket, now), false);
  assert.equal(ticketValid("", "session-1", mintTicket("", "session-1", now), now), false, "no secret, no ticket");
  assert.equal(ticketValid("secret", "session-1", ticket, now + TICKET_MS), false);
  const [exp, signature] = ticket.split(".");
  const later = `${Number(exp) + 1000}.${signature}`;
  assert.equal(ticketValid("secret", "session-1", later, now), false, "its end can't be moved");
  assert.equal(ticketValid("secret", "session-1", null, now), false);
});

test("the second secret: the right key, or a ticket on a read", () => {
  const facts = { keyMatches: (given: string) => given === key, ticketSecret: "secret", binding: "s", now: 5 };
  assert.equal(showsSecondSecret(req({ "x-kinbot-key": key }), facts), true);
  assert.equal(showsSecondSecret(req({ "x-kinbot-key": newPageKey() }), facts), false);
  assert.equal(showsSecondSecret(req({}), facts), false, "the cookie alone");
  const url = `/api/bots?kinbot_ticket=${mintTicket("secret", "s", 5)}`;
  assert.equal(showsSecondSecret(req({}, { url }), facts), true);
  assert.equal(showsSecondSecret(req({}, { url, method: "PUT" }), facts), false);
});
