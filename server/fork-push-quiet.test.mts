// fork: "push only what needs me": quiet while a desktop is active, never at the cost of missing something, what a failed send
// means, and the room's attention rules. Every held push must reach the person in the end: these tests say how.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { generateVAPIDKeys, WebPushError } from "web-push";
import {
  ACTIVE_MS,
  classifyPushError,
  createActivity,
  parseClientReport,
  presenceAllowed,
} from "./fork-push-quiet.mts";
import { createPushNotifier, createPushStore, type PushPayload } from "./push.mts";
import { forUser, lastAttentionAt, mentionsUser, roomHasNews } from "../shared/fork-room-attention.mts";

const keys = generateVAPIDKeys();
const keysOf = { p256dh: "p256dh-value-1234567890", auth: "auth-value-1234" };
const phone = { endpoint: "https://push.example/phone", keys: keysOf };
const laptop = { endpoint: "https://push.example/laptop", keys: keysOf };
const desktopClient = (active: boolean, id = "desktop-tab-1") => ({ id, device: "desktop" as const, active });
const phoneClient = (active: boolean, id = "phone-tab-001") => ({ id, device: "phone" as const, active });
const MIN = 60_000;
/** The same limits push.mts holds. */
const HOLD_MAX = 10 * MIN;
const GRACE = 20_000;

/** A store with a clock the test moves, and every delivery recorded. `open` makes another store on the same file: a gateway restart. */
async function harness(failWith?: () => Error | null) {
  let time = Date.parse("2026-12-07T10:00:00Z");
  const delivered: { endpoint: string; payload: PushPayload }[] = [];
  const file = path.join(await mkdtemp(path.join(tmpdir(), "kinbot-quiet-")), "push.json");
  const open = () =>
    createPushStore({
      file,
      generateKeys: () => keys,
      now: () => new Date(time),
      sender: async (target, body) => {
        const problem = failWith?.();
        if (problem) throw problem;
        delivered.push({ endpoint: target.endpoint, payload: JSON.parse(String(body)) });
      },
    });
  const store = open();
  await store.subscribe(phone, undefined, undefined, "phone");
  await store.subscribe(laptop, undefined, undefined, "desktop");
  const to = (endpoint: string) => delivered.filter((item) => item.endpoint === endpoint);
  return {
    store,
    open,
    delivered,
    to,
    onPhone: () => to(phone.endpoint).map((item) => `${item.payload.kind}:${item.payload.body}`),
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
  activity.report(desktopClient(true), laptop.endpoint, "bot:atlas");
  assert.equal(activity.holds(phone.endpoint), true, "the phone is quiet while the desktop is active");
  assert.equal(activity.holds(laptop.endpoint), false, "the desktop's own subscription is its page's business");
  assert.equal(activity.desktopViewing("bot:atlas"), true);
  assert.equal(activity.desktopViewing("bot:other"), false);
  assert.equal(activity.desktopViewing(null), false);
  time += ACTIVE_MS - 1;
  assert.equal(activity.holds(phone.endpoint), true);
  time += 2;
  assert.equal(activity.holds(phone.endpoint), false, "no heartbeat for 30 s: the tab is gone");
  assert.equal(activity.desktopViewing("bot:atlas"), false);
  activity.report(desktopClient(true), laptop.endpoint);
  activity.report(desktopClient(false), laptop.endpoint);
  assert.equal(activity.holds(phone.endpoint), false, "idle or in the background is not active");
});

test("a heartbeat with no Origin needs the signed-in session; a page's own report carries an Origin", () => {
  assert.equal(presenceAllowed({ headers: {} }, false), false, "a script on this machine, no session: refused");
  assert.equal(presenceAllowed({ headers: {} }, true), true, "a signed-in client with no Origin");
  assert.equal(presenceAllowed({ headers: { origin: "http://127.0.0.1:3780" } }, false), true, "the app's own page");
});

test("a result the desktop is looking at is not held for the phone, and is not replayed", async () => {
  const { store, onPhone, advance } = await harness();
  await store.presence(laptop.endpoint, "atlas", null, null, desktopClient(true));
  const result = await store.send(reply);
  assert.equal(result.sent, 0);
  assert.equal(result.quiet, 1);
  advance(HOLD_MAX + MIN);
  await store.flush();
  assert.deepEqual(onPhone(), [], "the person saw it on the desktop");
});

test("a result the active desktop's own subscription received is not held for the phone", async () => {
  const { store, onPhone, to, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true)); // looking at another chat
  await store.send(reply);
  assert.equal(to(laptop.endpoint).length, 1, "the laptop was sent it, so it was shown");
  advance(HOLD_MAX + MIN);
  await store.flush();
  assert.deepEqual(onPhone(), []);
});

test("a result is held, not dropped, when the active desktop has no subscription and shows something else", async () => {
  const { store, onPhone } = await harness();
  // A desktop that never turned push on (so nothing was sent to it) and is looking at another chat.
  await store.unsubscribe(laptop.endpoint);
  await store.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
  const result = await store.send(reply);
  assert.equal(result.sent, 0);
  assert.deepEqual(onPhone(), [], "held while it is active");
  await store.presence("https://push.example/none", null, null, null, desktopClient(false, "desktop-nosub")); // the person leaves
  await store.flush();
  assert.deepEqual(onPhone(), ["finished:Done"], "and sent when they go idle");
});

test("with only the desktop tab idle in the background, the phone still gets it", async () => {
  const { store, onPhone } = await harness();
  await store.presence(laptop.endpoint, null, null, null, desktopClient(false));
  await store.send(reply);
  assert.deepEqual(onPhone(), ["finished:Done"]);
});

test("a heartbeat that stops lets the phone hear again without anyone telling it", async () => {
  const { store, onPhone, advance } = await harness();
  await store.presence(laptop.endpoint, null, null, null, desktopClient(true));
  advance(ACTIVE_MS + 1_000);
  await store.send(reply);
  assert.deepEqual(onPhone(), ["finished:Done"]);
});

test("a malformed client report is refused and changes nothing", async () => {
  const { store, onPhone } = await harness();
  assert.deepEqual(
    await store.presence(laptop.endpoint, null, null, null, { id: "x", device: "desktop", active: true }),
    {
      ok: false,
      message: 'client must be { id, device: "phone" | "desktop", active: boolean }.',
    },
  );
  await store.send(reply);
  assert.deepEqual(onPhone(), ["finished:Done"]);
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
  assert.ok(delivered.filter((item) => item.endpoint === phone.endpoint).length >= 1);
});

test("a request that waits for the person is kept while the desktop is active, and sent once it goes idle", async () => {
  const { store, onPhone } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  assert.deepEqual(onPhone(), []);
  await store.presence(laptop.endpoint, null, null, null, desktopClient(false)); // the person walked away
  await store.flush();
  assert.deepEqual(onPhone(), ["waiting:Wants to run a command"]);
});

test("a held request goes out when the desktop's heartbeat simply stops", async () => {
  const { store, onPhone, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  advance(ACTIVE_MS + 1_000);
  await store.flush();
  assert.deepEqual(onPhone(), ["waiting:Wants to run a command"]);
});

test("a held request is sent after the time limit even while the desktop stays active, and never dropped, however long", async () => {
  const { store, onPhone, advance } = await harness();
  // The desktop has push off and the person chats with another bot for 45 minutes; bot B asks for approval at minute 5.
  await store.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
  advance(5 * MIN);
  await store.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
  await store.send(ask);
  for (let minute = 0; minute < 9; minute += 1) {
    advance(MIN);
    await store.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
    await store.flush();
  }
  assert.deepEqual(onPhone(), [], "under the limit it is still held for an active desktop");
  advance(2 * MIN);
  await store.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
  await store.flush();
  assert.deepEqual(
    onPhone(),
    ["waiting:Wants to run a command"],
    "past the limit it reaches the phone, desktop or not",
  );
  advance(45 * MIN);
  await store.flush();
  assert.equal(onPhone().length, 1, "once, not again");
});

test("a held request that waits longer than the old half hour still goes out when the person leaves", async () => {
  const { store, onPhone, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  advance(45 * MIN); // the desktop's heartbeat lapsed meanwhile (nothing renewed it)
  await store.flush();
  assert.deepEqual(onPhone(), ["waiting:Wants to run a command"]);
});

test("a held request that was answered meanwhile is not sent afterwards, and a finished run is held for it only once", async () => {
  const { store, onPhone } = await harness();
  await store.unsubscribe(laptop.endpoint);
  await store.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
  await store.send(ask);
  await store.send({ ...ask, kind: "resolved", body: "Answered" }); // answered at the desktop
  await store.presence("https://push.example/none", null, null, null, desktopClient(false, "desktop-nosub"));
  await store.flush();
  assert.deepEqual(
    onPhone(),
    [],
    "the answered request is gone, and the phone never had a notice for 'Answered' to close",
  );
});

test("two holds with one tag are one: the latest words go out, once", async () => {
  const { store, onPhone } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  await store.send({ ...ask, body: "Wants to change files" });
  await store.presence(laptop.endpoint, null, null, null, desktopClient(false));
  await store.flush();
  await store.flush();
  assert.deepEqual(onPhone(), ["waiting:Wants to change files"]);
});

test("more held than the limit sends the oldest at once: nothing is dropped, and nothing waiting is the one lost", async () => {
  const { store, onPhone } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  for (let index = 0; index < 101; index += 1)
    await store.send({ ...ask, tag: `waiting:atlas:t${index}`, body: `ask ${index}` });
  assert.deepEqual(onPhone(), ["waiting:ask 0"], "the oldest went out as the 101st came in");
  await store.presence(laptop.endpoint, null, null, null, desktopClient(false));
  await store.flush();
  assert.equal(onPhone().length, 101, "and every other one is still sent when the person leaves");
});

test("a gateway that restarts keeps what it held, and sends it when no desktop shows up", async () => {
  const { store, open, onPhone, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  assert.deepEqual(onPhone(), []);
  const restarted = open();
  await restarted.start(); // reads what the old process left; no heartbeat has arrived yet
  advance(5_000);
  await restarted.flush();
  assert.deepEqual(onPhone(), [], "it waits a moment for the desktop to report");
  advance(GRACE);
  await restarted.flush();
  assert.deepEqual(onPhone(), ["waiting:Wants to run a command"], "no heartbeat came: sent");
});

test("after a restart a desktop that reports again keeps holding, and the held push waits for it to leave", async () => {
  const { store, open, onPhone, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  const restarted = open();
  await restarted.start();
  advance(5_000);
  await restarted.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  advance(GRACE);
  await restarted.flush();
  assert.deepEqual(onPhone(), [], "the desktop is active again: still held");
  await restarted.presence(laptop.endpoint, null, null, null, desktopClient(false));
  await restarted.flush();
  assert.deepEqual(onPhone(), ["waiting:Wants to run a command"]);
});

test("a request answered while the gateway was away is not sent stale after the restart", async () => {
  const { store, open, onPhone, advance } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask);
  await store.send({ ...ask, tag: "waiting:atlas:t2", body: "still open" });
  const restarted = open();
  await restarted.start();
  await restarted.answered(["t1", "t9"]); // T3's snapshot: t1 no longer waits; t2 is not mentioned (it may only be omitted)
  advance(GRACE + 1_000);
  await restarted.flush();
  assert.deepEqual(onPhone(), ["waiting:still open"]);
});

test("a room's request closed on the desktop cancels its hold, and the phone is never told", async () => {
  const { store, onPhone } = await harness();
  await store.unsubscribe(laptop.endpoint);
  await store.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
  const waiting: PushPayload = {
    title: "#Design",
    body: "Alpha is waiting for you",
    tag: "waiting:room:r1:alpha",
    url: "/?room=r1",
    room: "r1",
    kind: "waiting",
  };
  await store.send(waiting);
  await store.send({ ...waiting, kind: "resolved", body: "Answered" });
  await store.presence("https://push.example/none", null, null, null, desktopClient(false, "desktop-nosub"));
  await store.flush();
  assert.deepEqual(onPhone(), []);
});

test("a 'resolved' goes only to the devices that got the notice it closes", async () => {
  const { store, to } = await harness();
  await store.presence(laptop.endpoint, "other-bot", null, null, desktopClient(true));
  await store.send(ask); // the laptop is sent it; the phone is held
  await store.send({ ...ask, kind: "resolved", body: "Answered" });
  assert.deepEqual(
    to(laptop.endpoint).map((item) => item.payload.kind),
    ["waiting", "resolved"],
  );
  assert.deepEqual(to(phone.endpoint), [], "the phone has no notice to close: no bare 'Answered'");
});

test("a 'resolved' after a restart goes to every device: it is not known who had the notice", async () => {
  const { store, open, to } = await harness();
  await store.send(ask);
  const restarted = open();
  await restarted.send({ ...ask, kind: "resolved", body: "Answered" });
  assert.deepEqual(
    to(phone.endpoint).map((item) => item.payload.kind),
    ["waiting", "resolved"],
  );
});

test("the kind of each device survives a restart, so the desktop is not mistaken for a phone", async () => {
  const { open, to } = await harness();
  const restarted = open();
  await restarted.start();
  // A desktop with no subscription is active; the laptop's own subscription is a desktop's and is not held for it.
  await restarted.presence("https://push.example/none", "other-bot", null, null, desktopClient(true, "desktop-nosub"));
  await restarted.send(reply);
  assert.equal(to(laptop.endpoint).length, 1, "the laptop is known to be a desktop, as before the restart");
  assert.equal(to(phone.endpoint).length, 0, "the phone is held");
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
  assert.equal(mentionsUser("@Bruno Alves decide", "Bruno Alves"), true);
  assert.equal(mentionsUser("@Bruno decide", undefined), false);
  assert.equal(mentionsUser("@all weigh in", "Bruno"), false);
  assert.equal(mentionsUser("email you@example.com", undefined), false, "an address is not a mention");
  assert.equal(mentionsUser("`@you` in code", undefined), false);
});

test("the person's name is found by its first word, and whatever the case and the accents", () => {
  assert.equal(mentionsUser("@Bruno can you look?", "Bruno Alves"), true, "the first name alone");
  assert.equal(mentionsUser("@bruno can you look?", "Bruno Alves"), true, "any case");
  assert.equal(mentionsUser("@Joao can you look?", "João Silva"), true, "no accent in the text");
  assert.equal(mentionsUser("@João can you look?", "Joao Silva"), true, "no accent in the name");
  assert.equal(mentionsUser("@JOÃO", "joao"), true);
  assert.equal(mentionsUser("@Brunos can you look?", "Bruno Alves"), false, "another name that starts the same");
  assert.equal(mentionsUser("@Alves can you look?", "Bruno Alves"), false, "only the first word, not any word");
  assert.equal(mentionsUser("@user and @you always work", "Bruno Alves"), true);
});

test("a room is unread only for what is for the person", () => {
  const turns = [
    { at: "2026-12-07T09:00:00Z", runs: [{ at: "2026-12-07T09:01:00Z" }] },
    {
      at: "2026-12-07T09:00:30Z",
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

test("the notifier's first snapshot tells which threads no longer wait for the person", async () => {
  let handler: ((event: unknown) => void) | null = null;
  const client = {
    stream(_tag: string, _payload: unknown, onItem: (event: unknown) => void) {
      handler = onItem;
      return { done: new Promise<void>(() => {}), cancel: () => {} };
    },
  };
  const answered: string[][] = [];
  const notifier = createPushNotifier({
    connect: async () => client as never,
    bots: async () => [],
    send: async () => {},
    answered: (ids) => answered.push(ids),
    retryMs: 60_000,
    log: () => {},
  });
  void notifier.start();
  await new Promise((resolve) => setImmediate(resolve));
  handler!({
    kind: "snapshot",
    snapshot: {
      threads: [
        { id: "t-waiting", status: "waiting", pendingRuntimeRequest: { id: "r1" } },
        { id: "t-answered", status: "running", pendingRuntimeRequest: null },
        {
          id: "t-archived",
          status: "waiting",
          pendingRuntimeRequest: { id: "r2" },
          archivedAt: "2026-12-07T09:00:00Z",
        },
      ],
    },
  });
  assert.deepEqual(
    answered,
    [["t-answered", "t-archived"]],
    "a thread that is not in the snapshot is not named: it may only be omitted",
  );
  notifier.stop();
});
