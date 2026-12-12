// "push only what needs me", the page's half: what counts as active (a visible, focused tab with recent input), what the
// heartbeat tells the gateway (with push on or off, phone or desktop), the unread dot of a room, the routine's switch, and the
// words of a failed test. The gateway's half is server/push-quiet.test.mts.
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";

const globals = globalThis as Record<string, unknown>;
const saved = {
  window: globals.window,
  document: globals.document,
  navigator: globals.navigator,
  fetch: globals.fetch,
  sessionStorage: globals.sessionStorage,
  matchMedia: globals.matchMedia,
};
afterEach(() => {
  mock.timers.reset();
  for (const [key, value] of Object.entries(saved))
    Object.defineProperty(globals, key, { value, configurable: true, writable: true });
});
const define = (key: string, value: unknown) =>
  Object.defineProperty(globals, key, { value, configurable: true, writable: true });

const { deviceKindOf, IDLE_MS, isActive, watchInput } = await import("../src/lib/kinbot/activity.ts");
const { startPushPresence } = await import("../src/lib/push.ts");
const { roomUnread } = await import("../src/lib/kinbot/roomUnread.ts");
const { routineNotifyCopy } = await import("../src/lib/kinbot/routineNotify.ts");
const { explainTest, sendTestNotification, testCauseCopy } = await import("../src/lib/kinbot/notifySetup.ts");

test("active means visible, focused and touched recently; a tab left open behind another window is not", () => {
  const base = { visible: true, focused: true, lastInputAt: 1_000, now: 2_000 };
  assert.equal(isActive(base), true);
  assert.equal(isActive({ ...base, visible: false }), false, "hidden: another tab or a locked screen");
  assert.equal(isActive({ ...base, focused: false }), false, "visible beside the window the person is using");
  assert.equal(isActive({ ...base, now: 1_000 + IDLE_MS - 1 }), true);
  assert.equal(isActive({ ...base, now: 1_000 + IDLE_MS }), false, "no input for two minutes: gone to make coffee");
});

test("a touch screen or a phone's browser is a phone; a laptop with a touch screen and a mouse is a desktop", () => {
  assert.equal(deviceKindOf({ coarsePointer: true, mobileAgent: true }), "phone");
  assert.equal(
    deviceKindOf({ coarsePointer: true, mobileAgent: false }),
    "phone",
    "an iPad asking for the desktop site",
  );
  assert.equal(deviceKindOf({ coarsePointer: false, mobileAgent: true }), "phone");
  assert.equal(deviceKindOf({ coarsePointer: false, mobileAgent: false }), "desktop");
});

/** A window that records its listeners and lets the test fire them. */
function fakeWindow() {
  const listeners = new Map<string, (() => void)[]>();
  return {
    addEventListener: (type: string, listener: () => void) =>
      listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    fire: (type: string) => (listeners.get(type) ?? []).forEach((listener) => listener()),
  };
}

test("input wakes the page at once after it was idle, and a moving mouse is counted only now and then", () => {
  let now = 10_000;
  const win = fakeWindow();
  let woke = 0;
  const input = watchInput(
    win,
    () => now,
    () => (woke += 1),
  );
  now += 30_000;
  win.fire("keydown");
  assert.equal(woke, 0, "typing while active is not a wake-up");
  assert.equal(input.lastInputAt(), now);
  now += IDLE_MS + 1;
  win.fire("pointerdown");
  assert.equal(woke, 1, "sitting down again is said straight away, not at the next heartbeat");
  const before = input.lastInputAt();
  now += 500;
  win.fire("pointermove");
  win.fire("pointermove");
  assert.equal(input.lastInputAt() >= before, true);
  const afterMove = input.lastInputAt();
  now += 100;
  win.fire("pointermove");
  assert.equal(
    input.lastInputAt(),
    afterMove,
    "a mouse moves hundreds of times a second; it is read every two seconds",
  );
});

/** A page with no push at all (no PushManager), the clock and the gateway under the test's control. */
function page({ visible = true, focused = true, device = "desktop" as "desktop" | "phone" } = {}) {
  const calls: { url: string; body: any }[] = [];
  const win = fakeWindow();
  const doc = { visibilityState: visible ? "visible" : "hidden", hasFocus: () => focused, addEventListener() {} };
  define("window", win);
  define("document", doc);
  define("matchMedia", () => ({ matches: device === "phone" }));
  define("navigator", {
    userAgent: device === "phone" ? "Mozilla/5.0 (iPhone) Mobile" : "Mozilla/5.0 (X11; Linux)",
    serviceWorker: { getRegistration: async () => undefined },
  });
  define("sessionStorage", { getItem: () => null, setItem() {} });
  define("fetch", async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return Response.json({ ok: true });
  });
  return { calls, doc, win };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

const nothingOpen = () => ({ bot: null, room: null });

test("opening the page is not input: it starts idle, and the first real touch makes it active at once", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const { calls, win } = page();
  startPushPresence(nothingOpen, () => {});
  await settle();
  assert.equal(calls.length, 0, "nothing to say yet: not looking at a bot, and nobody has touched it");
  win.fire("pointerdown");
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.body.client.active, true, "sitting down is said straight away");
});

test("a page that has had no input says it is not active, even in front and focused", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const { calls } = page();
  startPushPresence(
    () => ({ bot: "atlas", room: null }),
    () => {},
  );
  await settle();
  assert.equal(calls[0]!.body.client.active, false, "loaded, visible, focused, untouched: the phone may buzz");
});

test("a desktop tab in front tells the gateway it is active, with push off and with no subscription at all", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const { calls, win } = page();
  startPushPresence(nothingOpen, () => {});
  win.fire("keydown");
  await settle();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "/api/push/presence");
  assert.equal(calls[0]!.body.client.active, true);
  assert.equal(calls[0]!.body.client.device, "desktop");
  assert.equal(calls[0]!.body.endpoint, undefined, "it has no push subscription, and still counts");
  assert.match(calls[0]!.body.client.id, /^[A-Za-z0-9_-]{8,64}$/u);
});

test("a tab that is hidden, or not focused, says it is not active; a phone says it is a phone", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const hidden = page({ visible: false });
  startPushPresence(
    () => ({ bot: "atlas", room: null }),
    () => {},
  );
  hidden.win.fire("keydown");
  await settle();
  assert.equal(hidden.calls[0]!.body.client.active, false, "it still says which bot it shows, as before");
  assert.equal(hidden.calls[0]!.body.bot, "atlas");
  const away = page({ focused: false, device: "phone" });
  startPushPresence(
    () => ({ bot: null, room: "r1" }),
    () => {},
  );
  away.win.fire("keydown");
  await settle();
  assert.equal(away.calls[0]!.body.client.active, false);
  assert.equal(away.calls[0]!.body.client.device, "phone");
  assert.equal(
    typeof away.calls[0]!.body.client.installed,
    "boolean",
    "a phone also says whether it is the app (#288)",
  );
  assert.equal(hidden.calls[0]!.body.client.installed, undefined, "a desktop doesn't");
});

test("after two minutes without input the heartbeat turns idle by itself", async () => {
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const { calls, win } = page();
  startPushPresence(nothingOpen, () => {});
  win.fire("keydown");
  await settle();
  assert.equal(calls.at(-1)!.body.client.active, true);
  mock.timers.tick(IDLE_MS + 13_000);
  await settle();
  assert.equal(calls.at(-1)!.body.client.active, false, "nobody has touched it: the phone may buzz again");
});

const tab = (name: string) =>
  import(`../src/lib/kinbot/activity.ts?tab=${name}`) as Promise<typeof import("../src/lib/kinbot/activity.ts")>;

test("a duplicated tab has its own id: it must not copy the one of the tab it came from", async () => {
  const storage = new Map<string, string>([["kinbot.client", "desktop-original-tab-0001"]]);
  define("sessionStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => void storage.set(key, value),
  });
  define("matchMedia", () => ({ matches: false }));
  define("navigator", { userAgent: "Mozilla/5.0 (X11; Linux)" });
  // Each import with its own query is a fresh module: one per tab.
  const first = await tab("1");
  const second = await tab("2");
  assert.notEqual(first.clientId(), "desktop-original-tab-0001");
  assert.notEqual(
    first.clientId(),
    second.clientId(),
    "two pages, two ids: the one behind can't cancel the one in front",
  );
  assert.match(first.clientId(), /^[A-Za-z0-9_-]{8,64}$/u);
  assert.equal(first.clientId(), first.clientId(), "and one page keeps its id");
});

test("a room's dot follows what is for the person: a conversation between bots leaves it alone", () => {
  const seen = "2026-12-07T09:30:00Z";
  const quiet = { lastActivityAt: "2026-12-07T10:05:00Z", lastAttentionAt: "2026-12-07T09:01:00Z" };
  assert.equal(roomUnread(quiet, seen, false), false, "the bots talked after the person looked, and it is not news");
  assert.equal(
    roomUnread({ ...quiet, lastAttentionAt: "2026-12-07T10:05:00Z" }, seen, false),
    true,
    "a reply to them is",
  );
  assert.equal(
    roomUnread({ ...quiet, lastAttentionAt: "2026-12-07T10:05:00Z" }, seen, true),
    false,
    "and not in the room they have open",
  );
  assert.equal(
    roomUnread({ lastActivityAt: "2026-12-07T10:05:00Z" }, seen, false),
    true,
    "a list saved before this existed keeps the old rule",
  );
});

test("the routine's switch is 'Notify me with the result' and says a quiet pass stays silent", () => {
  assert.equal(routineNotifyCopy(true, "Atlas").label, "Notify me with the result");
  assert.deepEqual(routineNotifyCopy(true, "Atlas"), {
    label: "Notify me with the result",
    hint: "Push to your phone · skip runs with nothing to act on",
  });
  assert.equal(routineNotifyCopy(false, "Atlas").hint, "Notifications are off for Atlas");
});

test("every way a test can fail has plain words and something to do, and never a bare status code", () => {
  for (const cause of [
    "permission-denied",
    "no-subscription",
    "expired",
    "vapid",
    "service",
    "network",
    "rate-limited",
    "too-large",
    "rejected",
    "gateway",
  ] as const) {
    const copy = testCauseCopy(cause, 400);
    assert.ok(copy.text.length > 20 && copy.text.endsWith("."), cause);
    if (cause !== "gateway" || copy.hint) assert.ok(copy.hint && copy.hint.length > 15, `${cause} says what to do`);
    assert.doesNotMatch(copy.text, /^\d+$|VAPID|endpoint|WebPushError/u);
  }
  assert.match(
    testCauseCopy("rejected", 400).text,
    /error 400/u,
    "the code is there for whoever searches for it, after the words",
  );
});

test("the gateway's answer becomes success or the first reason it gave", () => {
  assert.deepEqual(explainTest({ sent: 1 }, 12), {
    ok: true,
    text: "Test sent. It should pop up on this device now.",
    ms: 12,
  });
  assert.equal(explainTest({ sent: 0, registered: false }).cause, "no-subscription");
  assert.equal(explainTest({ sent: 0, registered: true, failures: [{ reason: "vapid", status: 403 }] }).cause, "vapid");
  const big = explainTest({ sent: 0, registered: true, failures: [{ reason: "too-large", status: 413 }] });
  assert.equal(big.cause, "too-large");
  assert.match(big.text, /too big/u);
  assert.doesNotMatch(
    `${big.text} ${big.hint}`,
    /off and on again/u,
    "turning it off and on does not make the test smaller",
  );
  assert.equal(
    explainTest({ sent: 0, removed: 1 }).cause,
    "expired",
    "an older gateway that only counted what it removed",
  );
  assert.equal(explainTest({ sent: 0, removed: 0 }).cause, "unknown");
});

test("the test names a blocked browser before it asks the gateway anything", async () => {
  define("Notification", { permission: "denied" });
  let asked = 0;
  define("fetch", async () => {
    asked += 1;
    return Response.json({});
  });
  const outcome = await sendTestNotification("https://push.example/device-1");
  assert.equal(outcome.cause, "permission-denied");
  assert.equal(asked, 0);
  delete (globals as Record<string, unknown>).Notification;
});
