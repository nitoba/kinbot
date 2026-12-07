// fork: "push only what needs me": quiet while a desktop is active, what a failed send means, and the room's attention rules.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { generateVAPIDKeys, WebPushError } from "web-push";
import { ACTIVE_MS, classifyPushError, createActivity, parseClientReport } from "./fork-push-quiet.mts";
import { createPushStore, type PushPayload } from "./push.mts";
import { forUser, lastAttentionAt, mentionsUser, roomHasNews } from "../shared/fork-room-attention.mts";

const keys = generateVAPIDKeys();
const keysOf = { p256dh: "p256dh-value-1234567890", auth: "auth-value-1234" };
const phone = { endpoint: "https://push.example/phone", keys: keysOf };
const laptop = { endpoint: "https://push.example/laptop", keys: keysOf };
const desktopClient = (active: boolean, id = "desktop-tab-1") => ({ id, device: "desktop" as const, active });
const phoneClient = (active: boolean, id = "phone-tab-001") => ({ id, device: "phone" as const, active });

/** A store with a clock the test moves, and every delivery recorded. */
async function harness(failWith?: () => Error | null) {
  let time = Date.parse("2026-12-07T10:00:00Z");
  const delivered: { endpoint: string; payload: PushPayload }[] = [];
  const file = path.join(await mkdtemp(path.join(tmpdir(), "kinbot-quiet-")), "push.json");
  const store = createPushStore({
    file,
    generateKeys: () => keys,
    now: () => new Date(time),
    sender: async (target, body) => {
      const problem = failWith?.();
      if (problem) throw problem;
      delivered.push({ endpoint: target.endpoint, payload: JSON.parse(String(body)) });
    },
  });
  await store.subscribe(phone, undefined, undefined, "phone");
  await store.subscribe(laptop, undefined, undefined, "desktop");
  return {
    store,
    delivered,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

const reply: PushPayload = {
  title: "Atlas",
  body: "Done",
  tag: "atlas",
  url: "/?bot=atlas",
  bot: "atlas",
  kind: "finished",
};
const ask: PushPayload = {
  title: "Atlas",
  body: "Wants to run a command",
  tag: "waiting:atlas:t1",
  url: "/?bot=atlas&thread=t1",
  bot: "atlas",
  thread: "t1",
  kind: "waiting",
};

test("a client report is read strictly, and a missing one is not an error", () => {
  assert.equal(parseClientReport(undefined), undefined);
  assert.deepEqual(parseClientReport(desktopClient(true)), desktopClient(true));
  for (const bad of [
    "x",
    7,
    {},
    { id: "short", device: "desktop", active: true },
    { id: "desktop-tab-1", device: "tablet", active: true },
    { id: "desktop-tab-1", device: "desktop", active: "yes" },
    { id: "../etc/passwd/x", device: "desktop", active: true },
  ]) {
    assert.equal(parseClientReport(bad), null, JSON.stringify(bad));
  }
});

test("only an active desktop holds a push back from another device, and it lapses on its own", () => {
  let time = 0;
  const activity = createActivity({ now: () => time });
  activity.learn(phone.endpoint, "phone");
  activity.learn(laptop.endpoint, "desktop");
  assert.equal(activity.holds(phone.endpoint), false, "nobody is active");
  activity.report(phoneClient(true), phone.endpoint);
  assert.equal(activity.holds(laptop.endpoint), false, "an active phone holds nothing back");
  assert.equal(activity.holds(phone.endpoint), false);
  activity.report(desktopClient(true), laptop.endpoint);
  assert.equal(activity.holds(phone.endpoint), true, "the phone is quiet while the desktop is active");
  assert.equal(activity.holds(laptop.endpoint), false, "the desktop's own subscription is its page's business");
  time += ACTIVE_MS - 1;
  assert.equal(activity.holds(phone.endpoint), true);
  time += 2;
  assert.equal(activity.holds(phone.endpoint), false, "no heartbeat for 30 s: the tab is gone");
  activity.report(desktopClient(true), laptop.endpoint);
  activity.report(desktopClient(false), laptop.endpoint);
  assert.equal(activity.holds(phone.endpoint), false, "idle or in the background is not active");
});

test("with the desktop focused and active, a reply sends no push to the phone", async () => {
  const { store, delivered } = await harness();
  // The laptop is looking at the very Bot that answered: its page shows it. The phone is the device that goes quiet.
  const before = await store.send(reply);
  assert.equal(before.sent, 2, "without an active desktop both devices are sent it");
  delivered.length = 0;
  await store.presence(laptop.endpoint, "atlas", null, null, desktopClient(true));
  const result = await store.send(reply);
  assert.equal(result.sent, 0);
  assert.equal(result.quiet, 1, "the phone was held back for the active desktop");
  assert.deepEqual(delivered, []);
});

test("the desktop's own subscription keeps its usual rules, the phone is the one that goes quiet", async () => {
  const { store, delivered } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  const result = await store.send(reply);
  assert.deepEqual(
    delivered.map((item) => item.endpoint),
    [laptop.endpoint],
  );
  assert.equal(result.quiet, 1);
});

test("with only the desktop tab idle in the background, the phone still gets it", async () => {
  const { store, delivered } = await harness();
  await store.presence(laptop.endpoint, null, null, null, desktopClient(false));
  await store.send(reply);
  assert.deepEqual(delivered.map((item) => item.endpoint).toSorted(), [laptop.endpoint, phone.endpoint]);
});

test("a desktop with no push subscription of its own still keeps the phone quiet", async () => {
  const { store, delivered } = await harness();
  const answer = await store.presence(
    "https://push.example/never-registered",
    null,
    null,
    null,
    desktopClient(true, "desktop-nosub"),
  );
  assert.deepEqual(
    answer,
    { ok: true, watching: false },
    "the gateway holds no subscription for it, and still hears it is active",
  );
  const result = await store.send(reply);
  assert.equal(
    delivered.some((item) => item.endpoint === phone.endpoint),
    false,
  );
  assert.equal(result.quiet, 1);
});

test("a heartbeat that stops lets the phone hear again without anyone telling it", async () => {
  const { store, delivered, advance } = await harness();
  await store.presence(laptop.endpoint, null, null, null, desktopClient(true));
  advance(ACTIVE_MS + 1_000);
  await store.send(reply);
  assert.ok(delivered.some((item) => item.endpoint === phone.endpoint));
});

test("a malformed client report is refused and changes nothing", async () => {
  const { store, delivered } = await harness();
  assert.deepEqual(
    await store.presence(laptop.endpoint, null, null, null, { id: "x", device: "desktop", active: true }),
    { ok: false, message: 'client must be { id, device: "phone" | "desktop", active: boolean }.' },
  );
  await store.send(reply);
  assert.ok(delivered.some((item) => item.endpoint === phone.endpoint));
});

test("the Settings test and a closing 'resolved' are never held back", async () => {
  const { store, delivered } = await harness();
  await store.presence(laptop.endpoint, null, null, null, desktopClient(true));
  const tried = await store.send(
    { title: "Kinbot", body: "Notifications work.", tag: "test:notification", url: "/" },
    { endpoint: phone.endpoint },
  );
  assert.equal(tried.sent, 1);
  await store.send({ ...ask, kind: "resolved", body: "Answered" });
  assert.ok(delivered.filter((item) => item.endpoint === phone.endpoint).length >= 2);
});

test("a request that waits for the person is kept while the desktop is active, and sent once it goes idle", async () => {
  const { store, delivered } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  assert.equal(
    delivered.some((item) => item.endpoint === phone.endpoint),
    false,
  );
  await store.presence(laptop.endpoint, null, null, null, desktopClient(false)); // the person walked away
  await store.flush();
  assert.deepEqual(
    delivered.filter((item) => item.endpoint === phone.endpoint).map((item) => item.payload.body),
    ["Wants to run a command"],
  );
});

test("a held request that was answered meanwhile is not sent afterwards, and a finished run is never replayed", async () => {
  const { store, delivered } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  await store.send(reply);
  await store.send({ ...ask, kind: "resolved", body: "Answered" }); // answered at the desktop
  await store.presence(laptop.endpoint, null, null, null, desktopClient(false));
  await store.flush();
  const onPhone = delivered.filter((item) => item.endpoint === phone.endpoint).map((item) => item.payload.kind);
  assert.deepEqual(
    onPhone,
    ["resolved"],
    "only the closing notice; the answered request and the result seen live are not replayed",
  );
});

test("a held request goes out when the desktop's heartbeat simply stops", async () => {
  const { store, delivered, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  advance(ACTIVE_MS + 1_000);
  await store.flush();
  assert.equal(delivered.filter((item) => item.endpoint === phone.endpoint).length, 1);
});

test("a held request does not wait forever: it lapses after half an hour", async () => {
  const { store, delivered, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  advance(31 * 60_000);
  await store.flush();
  assert.deepEqual(
    delivered.filter((item) => item.endpoint === phone.endpoint),
    [],
  );
});

for (const [name, error, reason, status] of [
  ["an expired subscription", () => new WebPushError("gone", 410, {} as never, "", phone.endpoint), "expired", 410],
  ["a missing one", () => new WebPushError("not found", 404, {} as never, "", phone.endpoint), "expired", 404],
  [
    "a refused signature",
    () => new WebPushError("forbidden", 403, {} as never, "BadJwtToken", phone.endpoint),
    "vapid",
    403,
  ],
  ["an unauthorized one", () => new WebPushError("unauthorized", 401, {} as never, "", phone.endpoint), "vapid", 401],
  [
    "a key mismatch",
    () =>
      new WebPushError("bad", 400, {} as never, "VapidPkHashMismatch: the vapid key does not match", phone.endpoint),
    "vapid",
    400,
  ],
  [
    "any other bad request",
    () => new WebPushError("bad", 400, {} as never, "InvalidTtl", phone.endpoint),
    "rejected",
    400,
  ],
  ["a payload too big", () => new WebPushError("big", 413, {} as never, "", phone.endpoint), "too-large", 413],
  ["a rate limit", () => new WebPushError("slow down", 429, {} as never, "", phone.endpoint), "rate-limited", 429],
  ["the push service failing", () => new WebPushError("down", 503, {} as never, "", phone.endpoint), "service", 503],
  ["web-push refusing the contact", () => new Error("Vapid subject is not a valid URL"), "vapid", 0],
  [
    "no answer at all",
    () => Object.assign(new Error("getaddrinfo ENOTFOUND push.example"), { code: "ENOTFOUND" }),
    "network",
    0,
  ],
] as const) {
  test(`a failed send says why: ${name}`, async () => {
    assert.deepEqual(classifyPushError(error()), { reason, status });
    const { store } = await harness(() => error());
    const result = await store.send(
      { title: "Kinbot", body: "test", tag: "test:notification", url: "/" },
      { endpoint: phone.endpoint },
    );
    assert.equal(result.sent, 0);
    assert.deepEqual(result.failures, [{ reason, status }]);
    assert.equal(result.removed, reason === "expired" ? 1 : 0, "only an expired subscription is forgotten");
  });
}

test("a send that worked reports no failure, and the result keeps its old shape", async () => {
  const { store } = await harness();
  assert.deepEqual(await store.send(reply, { endpoint: phone.endpoint }), { sent: 1, removed: 0, watching: 0 });
});

test("a reply is for the person when they waited for it or it speaks to them; an older record counts", () => {
  assert.equal(forUser({}), true);
  assert.equal(forUser({ viaBot: true }), false);
  assert.equal(forUser({ viaBot: true, toUser: true }), true);
  assert.equal(mentionsUser("Plan B. @you decide", undefined), true);
  assert.equal(mentionsUser("Plan B. @User decide", undefined), true);
  assert.equal(mentionsUser("@Bruno decide", "Bruno"), true);
  assert.equal(mentionsUser("@Bruno decide", undefined), false);
  assert.equal(mentionsUser("@all weigh in", "Bruno"), false);
  assert.equal(mentionsUser("email you@example.com", undefined), false, "an address is not a mention");
  assert.equal(mentionsUser("`@you` in code", undefined), false);
});

test("a room is unread only for what is for the person", () => {
  const turns = [
    { at: "2026-12-07T09:00:00Z", runs: [{ at: "2026-12-07T09:01:00Z" }] },
    {
      at: "2026-12-07T10:00:00Z",
      origin: "bot" as const,
      runs: [
        { at: "2026-12-07T10:01:00Z", viaBot: true },
        { at: "2026-12-07T10:05:00Z", viaBot: true },
      ],
    },
  ];
  assert.equal(lastAttentionAt(turns), "2026-12-07T09:01:00Z", "a conversation between bots changes nothing");
  assert.equal(
    lastAttentionAt([{ ...turns[1]!, runs: [{ at: "2026-12-07T10:05:00Z", viaBot: true, toUser: true }] }]),
    "2026-12-07T10:05:00Z",
  );
  const room = { lastActivityAt: "2026-12-07T10:05:00Z", lastAttentionAt: "2026-12-07T09:01:00Z" };
  assert.equal(roomHasNews(room, "2026-12-07T09:30:00Z"), false);
  assert.equal(roomHasNews(room, undefined), true, "never opened: the earlier reply is still new");
  assert.equal(roomHasNews({ lastActivityAt: "2026-12-07T10:05:00Z", lastAttentionAt: null }, undefined), false);
  assert.equal(
    roomHasNews({ lastActivityAt: "2026-12-07T10:05:00Z" }, "2026-12-07T09:30:00Z"),
    true,
    "a copy saved before this field existed keeps the old rule",
  );
});
