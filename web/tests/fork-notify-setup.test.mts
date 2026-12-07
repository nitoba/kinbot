// fork: the notifications step's rules (lib/fork/notifySetup.ts): which stage a device is in, what the card says, the
// two gateway calls behind "Send a test", and when Home offers the step.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

const globals = globalThis as Record<string, unknown>;
const saved = {
  window: globals.window,
  Notification: globals.Notification,
  navigator: globals.navigator,
  fetch: globals.fetch,
  localStorage: globals.localStorage,
};
afterEach(() => {
  for (const [key, value] of Object.entries(saved))
    Object.defineProperty(globals, key, { value, configurable: true, writable: true });
});
const define = (key: string, value: unknown) =>
  Object.defineProperty(globals, key, { value, configurable: true, writable: true });
const storage = () => {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
};

const {
  dismissNudge,
  loadNotifyState,
  notifyCopy,
  notifyStage,
  nudgeDismissed,
  plainReason,
  sendTestNotification,
  shouldNudge,
} = await import("../src/lib/fork/notifySetup.ts");

function PushManagerStub() {}
const device = (extra = {}) => ({
  supported: true,
  secure: true,
  permission: "default" as const,
  subscribed: false,
  ...extra,
});

test("a device is on only when the browser has a subscription and the gateway holds it", () => {
  assert.equal(notifyStage(device({ permission: "granted", subscribed: true }), true), "on");
  assert.equal(
    notifyStage(device({ permission: "granted", subscribed: true }), false),
    "off",
    "the gateway forgot or refused it",
  );
  assert.equal(notifyStage(device(), false), "off");
  assert.equal(notifyStage(device({ permission: "denied" }), false), "blocked");
  assert.equal(notifyStage(device({ supported: false }), false), "unsupported");
  assert.equal(notifyStage(device({ secure: false }), false), "insecure", "no HTTPS wins over everything else");
});

test("every stage says what to do, and the off stage is the invitation", () => {
  assert.equal(notifyCopy("off").title, "Tell me when a bot needs me");
  assert.match(notifyCopy("blocked").text, /allow Notifications/u);
  assert.match(notifyCopy("on").text, /needs you, finishes a job, or a routine fails/u);
  for (const stage of ["on", "off", "blocked", "insecure", "unsupported"] as const)
    assert.ok(notifyCopy(stage).text.length > 20);
});

test("the state combines the browser's subscription with what the gateway holds", async () => {
  const subscription = { endpoint: "https://push.example/device-1" };
  define("localStorage", storage());
  define("Notification", { permission: "granted" });
  define("window", { PushManager: PushManagerStub });
  define("navigator", {
    serviceWorker: {
      async getRegistration() {
        return {
          pushManager: {
            async getSubscription() {
              return subscription;
            },
          },
        };
      },
    },
  });
  const asked: string[] = [];
  define("fetch", async (url: string) => {
    asked.push(url);
    return Response.json({ publicKey: "k", devices: 2, registered: true });
  });
  const state = await loadNotifyState();
  assert.deepEqual([state.stage, state.devices, state.endpoint], ["on", 2, subscription.endpoint]);
  assert.equal(asked[0], `/api/push?endpoint=${encodeURIComponent(subscription.endpoint)}`);
  define("fetch", async () => Response.json({ devices: 1, registered: false }));
  assert.equal((await loadNotifyState()).stage, "off");
  define("fetch", async () => {
    throw new Error("gateway down");
  });
  const offline = await loadNotifyState();
  assert.deepEqual([offline.stage, offline.devices], ["off", null], "an unreachable gateway never shows on");
});

test("the test goes to this device only and says whether the push service took it", async () => {
  assert.equal((await sendTestNotification(undefined)).ok, false);
  const calls: { url: string; body: unknown }[] = [];
  define("fetch", async (url: string, init: { body: string }) => {
    calls.push({ url, body: JSON.parse(init.body) });
    return Response.json({ sent: 1, removed: 0, watching: 0 });
  });
  const sent = await sendTestNotification("https://push.example/device-1");
  assert.deepEqual(calls, [{ url: "/api/push/test", body: { endpoint: "https://push.example/device-1" } }]);
  assert.equal(sent.ok, true);
  assert.equal(typeof sent.ms, "number");
  define("fetch", async () => Response.json({ sent: 0, removed: 1, watching: 0 }));
  const refused = await sendTestNotification("https://push.example/device-1");
  assert.equal(refused.ok, false);
  assert.match(`${refused.text} ${refused.hint}`, /off and on again/u);
  define("fetch", async () => new Response("no", { status: 500 }));
  assert.match((await sendTestNotification("https://push.example/device-1")).text, /500/u);
  define("fetch", async () => {
    throw new Error("offline");
  });
  assert.equal((await sendTestNotification("https://push.example/device-1")).text, "offline");
});

const state = (stage: "off" | "on" | "blocked", permission: "default" | "granted" | "denied" = "default") => ({
  stage,
  permission,
  devices: 0,
});

test("a browser error reads as a sentence, and our own reasons pass through", () => {
  const noService = plainReason("AbortError: Registration failed - push service not available");
  assert.match(noService, /no push service/);
  assert.doesNotMatch(noService, /AbortError/);
  assert.doesNotMatch(plainReason("NotAllowedError: Permission denied"), /NotAllowedError/);
  assert.doesNotMatch(plainReason("InvalidStateError: oops"), /InvalidStateError/);
  assert.equal(plainReason("Push is off on this device."), "Push is off on this device.");
  assert.equal(
    plainReason("The gateway refused the subscription (HTTP 500)."),
    "The gateway refused the subscription (HTTP 500).",
  );
});

test("Home offers the step only to someone who has not decided", () => {
  assert.equal(shouldNudge(state("off"), false, false), true);
  assert.equal(shouldNudge(state("on", "granted"), false, false), false, "already on");
  assert.equal(shouldNudge(state("blocked", "denied"), false, false), false, "the browser already said no");
  assert.equal(shouldNudge(state("off"), true, false), false, "dismissed here");
  assert.equal(shouldNudge(state("off"), false, true), false, "turned off here on purpose");
  assert.equal(shouldNudge(null, false, false), false, "not known yet");
});

test("dismissing is remembered on this device, and a browser without storage just asks again", () => {
  define("localStorage", storage());
  assert.equal(nudgeDismissed(), false);
  dismissNudge();
  assert.equal(nudgeDismissed(), true);
  define("localStorage", {
    getItem() {
      throw new Error("blocked");
    },
    setItem() {
      throw new Error("blocked");
    },
  });
  assert.equal(nudgeDismissed(), false);
  assert.doesNotThrow(dismissNudge);
});

test("a chat's page notice shares its tag and link with the gateway's push, so one replaces the other", async () => {
  const { notificationTarget } = await import("../src/lib/notification.ts");
  assert.deepEqual(notificationTarget("alpha", "finished", "chat-1", true), {
    tag: "alpha:chat-1",
    url: "/?bot=alpha&thread=chat-1",
  });
  assert.deepEqual(notificationTarget("alpha", "finished", "main"), { tag: "alpha", url: "/?bot=alpha" });
  assert.deepEqual(notificationTarget("alpha", "waiting", "chat-1", true), {
    tag: "waiting:alpha:chat-1",
    url: "/?bot=alpha&thread=chat-1",
  });
});
