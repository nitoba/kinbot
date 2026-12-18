// The first run's phone step on the gateway (issue #288): what it says about the phone, the test push that goes once, and the
// worker's "it was shown".
import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createPhoneLink, PHONE_SEEN_MS, PHONE_TEST_TAG, phoneRoutes } from "./phone-link.mts";

test("a phone counts as connected while it was heard from lately or holds a subscription; installed once it said so", () => {
  let clock = 1_000;
  const link = createPhoneLink({ now: () => clock });
  assert.deepEqual(link.status(0), { seen: false, installed: false, phones: 0, test: null });
  link.seen(false);
  assert.equal(link.status(0).seen, true);
  assert.equal(link.status(0).installed, false);
  clock += PHONE_SEEN_MS;
  assert.equal(link.status(0).seen, false, "ten minutes of silence");
  assert.equal(link.status(1).seen, true, "a phone that allowed notifications is connected");
  link.seen(true);
  link.seen(false);
  assert.equal(link.status(0).installed, true, "it stays installed");
});

test("only the test's own tag, after it went, marks it shown", () => {
  let clock = 5_000;
  const link = createPhoneLink({ now: () => clock });
  link.arrived(PHONE_TEST_TAG);
  assert.equal(link.status(1).test, null, "nothing went yet");
  link.sent();
  clock += 2_000;
  link.arrived("bot:atlas");
  assert.equal(link.status(1).test?.arrivedAt, null);
  link.arrived(PHONE_TEST_TAG);
  assert.deepEqual(link.status(1).test, { sentAt: 5_000, arrivedAt: 7_000 });
});

type Answer = { status: number; body: any };
let sent: Answer | null = null;
const call = async (
  handle: ReturnType<typeof phoneRoutes>,
  method: string,
  path: string,
  body: Record<string, unknown> | null = null,
) => {
  sent = null;
  const handled = await handle({ method, body } as unknown as IncomingMessage, {} as ServerResponse, path);
  return { handled, answer: sent as Answer | null };
};

test("the routes: the status, a test to every phone that goes once while it is on its way, and the worker's report", async () => {
  let clock = 10_000;
  const link = createPhoneLink({ now: () => clock });
  const pushes: { tag: string; endpoint: string }[] = [];
  let phones = ["https://push.example/a"];
  const handle = phoneRoutes(
    link,
    {
      phoneEndpoints: async () => phones,
      send: async (message, { endpoint }) => (pushes.push({ tag: message.tag, endpoint }), { sent: 1 }),
    },
    {
      send: (_res, status, body) => void (sent = { status, body }),
      readBody: async (req) => (req as unknown as { body: Record<string, unknown> }).body,
    },
    () => ({ title: "Kinbot", body: "Test" }),
  );
  assert.deepEqual((await call(handle, "GET", "/api/phone")).answer?.body, {
    seen: true,
    installed: false,
    phones: 1,
    test: null,
  });
  assert.equal((await call(handle, "POST", "/api/phone/test", {})).answer?.body.sent, 1);
  assert.deepEqual(pushes, [{ tag: PHONE_TEST_TAG, endpoint: "https://push.example/a" }]);
  clock += 1_000;
  assert.equal((await call(handle, "POST", "/api/phone/test", {})).answer?.body.sent, 0, "one on its way already");
  assert.equal((await call(handle, "POST", "/api/phone/test", { again: true })).answer?.body.sent, 1, "Send again");
  await call(handle, "POST", "/api/push/received", { tag: PHONE_TEST_TAG });
  assert.equal((await call(handle, "GET", "/api/phone")).answer?.body.test.arrivedAt, 11_000);
  phones = [];
  assert.equal(
    (await call(handle, "POST", "/api/phone/test", { again: true })).answer?.body.sent,
    0,
    "no phone, no test",
  );
  assert.equal((await call(handle, "GET", "/api/other")).handled, false);
});

test("(stage 2.8) a person's worker may say it showed a push, but only the owner's counts for the phone step", async () => {
  const link = createPhoneLink({ now: () => 1_000 });
  let owner = false;
  const handle = phoneRoutes(
    link,
    { phoneEndpoints: async () => ["https://push.example/a"], send: async () => ({ sent: 1 }) },
    {
      send: (_res, status, body) => void (sent = { status, body }),
      readBody: async (req) => (req as unknown as { body: Record<string, unknown> }).body,
      isOwner: () => owner,
    },
    () => ({ title: "Kinbot", body: "Test" }),
  );
  await call(handle, "POST", "/api/phone/test", {});
  const person = await call(handle, "POST", "/api/push/received", { tag: PHONE_TEST_TAG });
  assert.equal(person.answer?.status, 200);
  assert.equal(link.status(1).test?.arrivedAt, null, "a person's worker is no proof the owner's phone works");
  owner = true;
  await call(handle, "POST", "/api/push/received", { tag: PHONE_TEST_TAG });
  assert.equal(link.status(1).test?.arrivedAt, 1_000);
});
