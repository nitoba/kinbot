// The phone step's rows and words (issue #288, lib/kinbot/phoneLink.ts): what the computer shows for what the phone did.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

// Bundled, not type-checked here: the module reads the access state's type from lib/api.ts, which the tests' config can't check.
const env = await moduleEnv("phone-link", (path) => `export * from ${path("lib/kinbot/phoneLink.ts")};`);
const { awayOn, awayRoute, computerRows, hostOf, mailLink, phoneUrl, shouldTest, testLate, TEST_WAIT_MS } =
  env.mod as any;
after(() => env.close());

type PhoneStatus = {
  seen: boolean;
  installed: boolean;
  phones: number;
  test: { sentAt: number; arrivedAt: number | null } | null;
};
type AccessState = Record<string, any>;

const status = (patch: Partial<PhoneStatus> = {}): PhoneStatus => ({
  seen: false,
  installed: false,
  phones: 0,
  test: null,
  ...patch,
});
const states = (s: PhoneStatus | null, now = 0) => computerRows(s, now).map((row: any) => `${row.id}:${row.state}`);

test("the rows tick as the phone opens Kinbot, installs it and shows the test; the first one not done is current", () => {
  assert.deepEqual(states(null), ["scan:current", "install:next", "test:next"]);
  assert.deepEqual(states(status({ seen: true })), ["scan:done", "install:current", "test:next"]);
  assert.equal(computerRows(status({ seen: true }), 0)[1]!.sub, "Waiting for the install…");
  assert.deepEqual(states(status({ seen: true, installed: true })), ["scan:done", "install:done", "test:current"]);
  const going = status({ seen: true, installed: true, phones: 1, test: { sentAt: 100, arrivedAt: null } });
  assert.equal(computerRows(going, 200)[2]!.sub, "On its way…");
  assert.deepEqual(states(going, 100 + TEST_WAIT_MS), ["scan:done", "install:done", "test:failed"]);
  assert.equal(computerRows(going, 100 + TEST_WAIT_MS)[2]!.sub, "Didn't arrive in 30 seconds");
  const arrived = { ...going, test: { sentAt: 100, arrivedAt: 900 } };
  assert.deepEqual(states(arrived, 99_000), ["scan:done", "install:done", "test:done"]);
});

test("a test goes once a phone can get one, and is late only after 30 s without arriving", () => {
  assert.equal(shouldTest(status({ phones: 1 }), false), true);
  assert.equal(shouldTest(status({ phones: 1 }), true), false, "asked already on this visit");
  assert.equal(shouldTest(status(), false), false);
  assert.equal(testLate(status({ test: { sentAt: 0, arrivedAt: null } }), TEST_WAIT_MS - 1), false);
  assert.equal(testLate(status({ test: { sentAt: 0, arrivedAt: 5 } }), TEST_WAIT_MS * 2), false);
});

const access = (patch: Partial<AccessState> = {}): AccessState => ({
  password: { set: true, fromEnv: false },
  tailscale: { installed: false, enabled: false },
  tunnel: { enabled: false, url: null, error: null, available: false },
  cloudflareAccess: null,
  landingOnly: false,
  ...patch,
});

test("the way in: the address that is on, and which one Use away from home turns on", () => {
  assert.equal(phoneUrl(null), null);
  assert.equal(phoneUrl(access()), null);
  assert.equal(awayOn(access()), false);
  assert.equal(awayRoute(access()), null, "neither here: set it up in Settings");
  assert.equal(awayRoute(access({ tunnel: { enabled: false, url: null, error: null, available: true } })), "tunnel");
  const tailscale = access({
    tailscale: {
      installed: true,
      enabled: true,
      url: "https://kinbot.tail.ts.net",
      serving: true,
    },
  });
  assert.equal(awayRoute(tailscale), "tailscale", "Tailscale first, where it is installed");
  assert.equal(phoneUrl(tailscale), "https://kinbot.tail.ts.net");
  assert.equal(hostOf("https://kinbot.tail.ts.net/"), "kinbot.tail.ts.net");
  assert.match(
    mailLink("https://kinbot.tail.ts.net"),
    /^mailto:\?subject=Kinbot%20on%20my%20phone&body=https%3A%2F%2F/,
  );
});
