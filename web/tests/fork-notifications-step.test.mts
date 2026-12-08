// fork: the notifications step mounted in happy-dom, the browser and the gateway answered by the test: the offer, the
// turn on, "Send a test" and its answer, and the walls (blocked, unsupported). It is one component for Settings, Home and
// the onboarding, so what the host hears (`onStage`, `onDone`) is checked here too.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("notifications-step", (path) =>
  [
    `export { NotificationsStep } from ${path("components/fork/NotificationsStep.tsx")};`,
    `export { NotificationsNudge } from ${path("components/fork/NotificationsNudge.tsx")};`,
  ].join("\n"),
);
const { h, mount, unmount, click, buttonNamed, window } = env;
const { NotificationsStep, NotificationsNudge } = env.mod as any;
after(() => env.close());

const globals = globalThis as Record<string, unknown>;
const define = (key: string, value: unknown) =>
  Object.defineProperty(globals, key, { value, configurable: true, writable: true });
const ENDPOINT = "https://push.example/device-1";
function PushManagerStub() {}

/** A browser at `permission`; granting turns it on. `gateway` records what the page asked the gateway. */
function browser(
  permission: "default" | "granted" | "denied",
  { push = true, registered = false, testAnswer = { sent: 1, removed: 0, watching: 0 } as object } = {},
) {
  let subscription: { endpoint: string } | null =
    permission === "granted" && registered ? { endpoint: ENDPOINT } : null;
  const gateway: { url: string; body?: unknown }[] = [];
  const Notification = {
    permission,
    async requestPermission() {
      Notification.permission = "granted";
      return "granted";
    },
  };
  define("Notification", Notification);
  define("PushManager", push ? PushManagerStub : undefined);
  const registration = {
    pushManager: {
      async getSubscription() {
        return subscription;
      },
      async subscribe() {
        subscription = { endpoint: ENDPOINT };
        return { ...subscription, toJSON: () => ({ endpoint: ENDPOINT, keys: {} }) };
      },
    },
  };
  Object.defineProperty(window.navigator, "serviceWorker", {
    configurable: true,
    value: { ready: Promise.resolve(registration), getRegistration: async () => registration },
  });
  define("window", Object.assign(window, push ? { PushManager: PushManagerStub } : {}));
  if (!push) delete (window as unknown as Record<string, unknown>).PushManager;
  define("fetch", async (url: string, init?: { body?: string }) => {
    gateway.push({ url, body: init?.body ? JSON.parse(init.body) : undefined });
    if (url === "/api/push/key")
      return Response.json({
        publicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U",
      });
    if (url === "/api/push/subscribe") return Response.json({ ok: true, subscriptions: 1 });
    if (url === "/api/push/test") return Response.json(testAnswer);
    return Response.json({ devices: subscription ? 1 : 0, registered: !!subscription });
  });
  define("isSecureContext", true);
  return {
    gateway,
    get permission() {
      return Notification.permission;
    },
  };
}

afterEach(() => unmount());
const text = () => document.body.textContent ?? "";
const stage = () => document.querySelector("[data-notify-stage]")?.getAttribute("data-notify-stage");

test("a device that was never asked is offered the step with one button, and turning it on asks once and registers", async () => {
  const fake = browser("default");
  const stages: string[] = [];
  let done = 0;
  await mount(h(NotificationsStep, { onStage: (value: string) => stages.push(value), onDone: () => (done += 1) }));
  assert.equal(stage(), "off");
  assert.match(text(), /Tell me when a bot needs me/u);
  assert.ok(!buttonNamed("Send a test"), "nothing to test before it is on");
  await click(buttonNamed("Turn on notifications"));
  assert.equal(fake.permission, "granted");
  assert.ok(
    fake.gateway.some((call) => call.url === "/api/push/subscribe"),
    "this device is registered at the gateway",
  );
  assert.equal(stage(), "on");
  assert.match(text(), /Notifications are on/u);
  assert.equal(done, 1, "the host hears it once");
  assert.deepEqual([stages[0], stages.at(-1)], ["off", "on"]);
});

test("Send a test asks the gateway for this device only and says the result", async () => {
  const fake = browser("granted", { registered: true });
  await mount(h(NotificationsStep, {}));
  assert.equal(stage(), "on");
  await click(buttonNamed("Send a test"));
  const call = fake.gateway.find((item) => item.url === "/api/push/test");
  assert.deepEqual(call?.body, { endpoint: ENDPOINT });
  assert.match(text(), /Test sent/u);
  assert.ok(document.querySelector("[role=status]"), "the answer is announced");
});

test("a blocked browser says where to allow it and offers a re-check, never a dead button", async () => {
  browser("denied");
  await mount(h(NotificationsStep, {}));
  assert.equal(stage(), "blocked");
  assert.match(text(), /blocking them/u);
  assert.ok(buttonNamed("Check again"));
  assert.ok(!buttonNamed("Turn on notifications"));
});

test("a browser with no Push API is told so instead of being offered a button that fails", async () => {
  browser("default", { push: false });
  await mount(h(NotificationsStep, {}));
  assert.equal(stage(), "unsupported");
  assert.ok(!buttonNamed("Turn on notifications"));
});

test("Settings also shows the permission, the device count and a switch for this device", async () => {
  const fake = browser("granted", { registered: true });
  await mount(h(NotificationsStep, { details: true }));
  assert.match(text(), /Browser permission: Allowed · Devices that get notifications: 1/u);
  const toggle = document.querySelector<HTMLElement>("[role=switch][aria-label='Push notifications on this device']");
  assert.equal(toggle?.getAttribute("aria-checked"), "true");
  assert.ok(!buttonNamed("Turn off"), "the switch is the way off here");
  assert.ok(buttonNamed("Send a test"));
  assert.equal(fake.gateway.filter((call) => call.url === "/api/push/unsubscribe").length, 0);
  await click(toggle);
  assert.equal(
    fake.gateway.filter((call) => call.url === "/api/push/unsubscribe").length,
    1,
    "off tells the gateway to forget this device",
  );
});

test("Home's card appears for an undecided device, and its X is remembered", async () => {
  browser("default");
  window.localStorage.clear();
  await mount(h(NotificationsNudge, {}));
  assert.ok(document.querySelector("[data-testid=notifications-nudge]"));
  await click(document.querySelector("button[aria-label=Dismiss]"));
  assert.equal(document.querySelectorAll("[data-testid=notifications-nudge]").length, 0);
  assert.equal(window.localStorage.getItem("kinbot.notify.nudge"), "dismissed");
});

test("Home's card stays away from a device that is already on", async () => {
  browser("granted", { registered: true });
  window.localStorage.clear();
  await mount(h(NotificationsNudge, {}));
  assert.equal(document.querySelectorAll("[data-testid=notifications-nudge]").length, 0);
});

// fork: "push only what needs me": a test that fails says why, in words a person can act on.
for (const [name, answer, cause, said] of [
  [
    "the push service refuses Kinbot's key",
    { sent: 0, removed: 0, watching: 0, registered: true, failures: [{ reason: "vapid", status: 403 }] },
    "vapid",
    /didn't accept Kinbot's key/u,
  ],
  [
    "the sign-up has expired",
    { sent: 0, removed: 1, watching: 0, registered: true, failures: [{ reason: "expired", status: 410 }] },
    "expired",
    /sign-up has expired/u,
  ],
  [
    "the push service is down",
    { sent: 0, removed: 0, watching: 0, registered: true, failures: [{ reason: "service", status: 503 }] },
    "service",
    /isn't answering right now/u,
  ],
  [
    "the gateway can't reach it",
    { sent: 0, removed: 0, watching: 0, registered: true, failures: [{ reason: "network", status: 0 }] },
    "network",
    /couldn't reach the push service/u,
  ],
  [
    "the gateway doesn't hold this device",
    { sent: 0, removed: 0, watching: 0, registered: false },
    "no-subscription",
    /doesn't have this device on its list/u,
  ],
] as const) {
  test(`a failed test says why: ${name}`, async () => {
    browser("granted", { registered: true, testAnswer: answer });
    await mount(h(NotificationsStep, {}));
    await click(buttonNamed("Send a test"));
    const note = document.querySelector("[data-test-cause]");
    assert.equal(note?.getAttribute("data-test-cause"), cause);
    assert.match(note?.textContent ?? "", said);
    assert.match(
      note?.textContent ?? "",
      /off and on again|Try again|Check the internet|Wait a minute/u,
      "and what to do about it",
    );
    assert.ok(!/Test sent/u.test(text()));
  });
}

test("a test sent after the browser blocked notifications says so, without calling the gateway", async () => {
  const fake = browser("granted", { registered: true });
  await mount(h(NotificationsStep, {}));
  assert.equal(stage(), "on");
  (globals.Notification as { permission: string }).permission = "denied";
  await click(buttonNamed("Send a test"));
  assert.equal(document.querySelector("[data-test-cause]")?.getAttribute("data-test-cause"), "permission-denied");
  assert.match(text(), /Your browser is blocking notifications for Kinbot/u);
  assert.match(text(), /allow Notifications/u);
  assert.ok(!fake.gateway.some((call) => call.url === "/api/push/test"), "no point asking the gateway");
});
