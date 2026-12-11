// Access keys (server/access-keys.mts): what one may ask for, what is kept of it, and who it lets in. Through the real
// gateway: access-keys-gateway.test.mts.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { IncomingMessage } from "node:http";
import {
  AccessKeyError,
  addKey,
  createAccessKeys,
  keyMay,
  listKeys,
  presentedAccessKey,
  createKeyPace,
  type KeyWait,
} from "./access-keys.mts";
import { openAccountStore } from "./account-store.mts";
import { createMasker } from "./secret-mask.mts";
import { testDir } from "./testdirs.mts";

const request = (authorization?: string) =>
  ({ headers: authorization ? { authorization } : {}, socket: { remoteAddress: "127.0.0.1" } }) as IncomingMessage;

test("a key of one room reads it, writes in it and hears of it; nothing else", () => {
  const scope = { room: "abc123" };
  assert.equal(keyMay(scope, "GET", "/api/rooms/abc123"), "read");
  assert.equal(keyMay(scope, "POST", "/api/rooms/abc123/messages"), "send");
  assert.equal(keyMay(scope, "GET", "/api/events"), "events");
  for (const [method, route] of [
    ["GET", "/api/rooms"],
    ["GET", "/api/rooms/other"],
    ["GET", "/api/rooms/abc1234"],
    ["POST", "/api/rooms/other/messages"],
    ["GET", "/api/rooms/abc123/messages"],
    ["POST", "/api/rooms/abc123"],
    ["PATCH", "/api/rooms/abc123"],
    ["DELETE", "/api/rooms/abc123"],
    ["POST", "/api/rooms/abc123/stop"],
    ["POST", "/api/rooms/abc123/reset"],
    ["POST", "/api/rooms/abc123/discussions"],
    ["GET", "/api/rooms/abc123/"],
    ["GET", "/api/rooms/abc123/messages/"],
    ["GET", "/api/rooms//abc123"],
    ["GET", "/api/rooms/abc123%2f..%2fother"],
    ["GET", "/api/rooms/abc123\n"],
    ["HEAD", "/api/rooms/abc123"],
    ["POST", "/api/events"],
    ["GET", "/api/events/"],
    ["get", "/api/events"],
  ] as const)
    assert.equal(keyMay(scope, method, route), null, `${method} ${route}`);
});

test("a key of every room lists them too, and no more", () => {
  const scope = { rooms: "all" } as const;
  assert.equal(keyMay(scope, "GET", "/api/rooms"), "rooms");
  assert.equal(keyMay(scope, "GET", "/api/rooms/any"), "read");
  assert.equal(keyMay(scope, "POST", "/api/rooms/any/messages"), "send");
  assert.equal(keyMay(scope, "POST", "/api/rooms"), null);
  assert.equal(keyMay(scope, "DELETE", "/api/rooms/any"), null);
  assert.equal(keyMay(null, "GET", "/api/events"), null, "a scope this version doesn't know");
});

test("what is kept can't give a key back, and only the key itself is let in", () => {
  const dir = testDir("access-keys-");
  const store = openAccountStore(dir);
  const keys = createAccessKeys({ store });
  const { key, made } = addKey(store, { name: ' Discord\n"bridge" ', scope: { room: "abc" } });
  assert.match(key, /^kk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
  assert.equal(made.name, "Discord bridge");
  assert.throws(() => addKey(store, { name: "DISCORD bridge", scope: { rooms: "all" } }), AccessKeyError);
  for (const name of ["", "  ", "‮", "x".repeat(41), 5, null])
    assert.throws(() => addKey(store, { name, scope: { rooms: "all" } }), AccessKeyError);
  assert.equal(listKeys(store)[0]!.lastUsedAt, null);

  const admitted = keys.admit(request(), key);
  assert.deepEqual(admitted, { id: made.id, name: "Discord bridge", scope: { room: "abc" } });
  assert.ok(listKeys(store)[0]!.lastUsedAt, "its last use is noted");
  const last = key.at(-1) === "A" ? "B" : "A";
  for (const wrong of [`${key.slice(0, -1)}${last}`, key.slice(0, -1), `${key}A`])
    assert.equal(keys.admit(request(), wrong), "wrong");
  assert.equal(keys.remove(made.id), true);
  assert.equal(keys.admit(request(), key), "wrong");
  keys.stop();
  store.close();
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    assert.ok(!readFileSync(file).includes(key.slice(16)), name);
    if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o077, 0, name);
  }
});

test("wrong keys wait, and a good one doesn't wait for them", () => {
  const store = openAccountStore(testDir("access-keys-"));
  const keys = createAccessKeys({ store });
  const { key } = addKey(store, { name: "a", scope: { rooms: "all" } });
  const wrong = `kk_000000000000_${"x".repeat(43)}`;
  for (let i = 0; i < 5; i++) assert.equal(keys.admit(request(), wrong), "wrong");
  const waits = keys.admit(request(), wrong);
  assert.ok(typeof waits === "object" && "waitMs" in waits && waits.waitMs > 0);
  assert.ok("name" in (keys.admit(request(), key) as object));
  keys.stop();
  store.close();
});

test("a request that carries a key is a key's, however it is written", () => {
  for (const header of ["Bearer kk_x", "bearer kk_x", "BEARER   kk_x ", "Bearer KK_x"])
    assert.ok(presentedAccessKey(request(header)), header);
  for (const header of [undefined, "Bearer abc", "Basic kk_x", "kk_x"])
    assert.equal(presentedAccessKey(request(header)), null, String(header));
});

test("a scope a newer Kinbot wrote lets a key do nothing", () => {
  const store = openAccountStore(testDir("access-keys-"));
  store.addAccessKey({ id: "0123456789ab", name: "later", hash: "x", scope: "vault" });
  store.addAccessKey({ id: "0123456789ac", name: "odd", hash: "x", scope: "room:" });
  assert.deepEqual(
    listKeys(store).map((key) => key.scope),
    [null, null],
  );
  store.close();
});

test("a bot that shows a key shows a mark in its place", () => {
  const store = openAccountStore(testDir("access-keys-"));
  const { key } = addKey(store, { name: "a", scope: { rooms: "all" } });
  store.close();
  assert.ok(!createMasker().mask(`the key is ${key}.`).includes(key));
});

test("a key's messages: ten a minute, five waiting, one at a time, and another key has its own", async () => {
  let clock = 1_000_000;
  let queued = 0;
  const pace = createKeyPace({ waiting: async () => queued, now: () => clock });
  const one = { id: "a", name: "discord" };
  const send = (key = one) =>
    pace(key, async () => "sent").catch((error: KeyWait) => [error.status, error.code, error.retryAfterMs]);
  const burst = await Promise.all(Array.from({ length: 12 }, () => send()));
  assert.equal(burst.filter((each) => each === "sent").length, 10);
  assert.deepEqual(burst.at(-1), [429, "key-rate", 60_000]);
  assert.equal(await send({ id: "b", name: "cron" }), "sent");
  clock += 60_001;
  assert.equal(await send(), "sent");
  queued = 5;
  assert.deepEqual(await send(), [429, "key-queue", 15_000]);
  queued = 4;
  assert.equal(await send(), "sent", "a refused one doesn't count");
});
