// fork: what the onboarding page shows for the guide's state and for what is true now (lib/fork/onboardingModel.ts): the rail's
// rows and locks, Home's words, the crew's news from the providers' list, and the last step's summary. Pure: no DOM.
import assert from "node:assert/strict";
import { test } from "node:test";
import { seedState, type OnboardingState } from "../../shared/fork-onboarding.mts";
import {
  cheer,
  leftLabel,
  lockedBy,
  nextLine,
  noLive,
  progressOf,
  providerEvent,
  railOf,
  reachable,
  stumble,
  summaryOf,
  type Live,
} from "../src/lib/fork/onboardingModel.ts";
import type { ProviderInfo } from "../src/lib/fork/providersModel.ts";

const state = (patch: Partial<OnboardingState> = {}): OnboardingState => ({ ...seedState("new", 1), ...patch });
const live = (patch: Partial<Live> = {}): Live => ({ ...noLive, t3: "open", providersKnown: true, ...patch });
const rail = (s: OnboardingState, l: Live) => Object.fromEntries(railOf(s, l).map((item) => [item.id, item]));

const provider = (patch: Partial<ProviderInfo> = {}): ProviderInfo => ({
  id: "claudeAgent",
  driver: "claudeAgent",
  name: "Claude",
  installed: true,
  version: "1",
  enabled: true,
  status: "ready",
  message: null,
  signedIn: false,
  account: null,
  canInstall: true,
  signIn: "cli",
  task: null,
  ...patch,
});
const task = (patch: Record<string, unknown> = {}) =>
  ({
    kind: "sign-in",
    via: "cli",
    phase: "running",
    step: null,
    progress: null,
    interaction: null,
    message: null,
    startedAt: "2026-12-07T10:00:00.000Z",
    expiresAt: null,
    ...patch,
  }) as ProviderInfo["task"];

test("the rail has seven rows: done, current, next, and the T3 row says what it is doing", () => {
  const items = rail(state({ at: "providers", outcomes: { t3: "done" } }), live({ connected: ["Claude"] }));
  assert.equal(Object.keys(items).length, 7);
  assert.deepEqual(
    Object.keys(items),
    ["t3", "providers", "bot", "connect", "app", "notify", "ready"],
    "the optional step is the fourth",
  );
  assert.deepEqual([items.t3!.status, items.providers!.status, items.bot!.status], ["done", "current", "next"]);
  assert.equal(items.t3!.sub, "Connected");
  assert.equal(items.t3!.tone, "good");
  assert.equal(rail(state(), live({ t3: "connecting" })).t3!.sub, "Checking…");
  const down = rail(state(), live({ t3: "down" }));
  assert.equal(down.t3!.sub, "Not answering");
  assert.equal(down.t3!.tone, "bad");
});

test("steps after T3 are locked while T3 doesn't answer, and the AI step says why", () => {
  const items = rail(state(), live({ t3: "down" }));
  assert.deepEqual(
    ["providers", "bot", "connect", "app", "notify", "ready"].map((id) => items[id as "bot"]!.status),
    Array(6).fill("locked"),
  );
  assert.equal(items.providers!.sub, "Needs T3 Code");
  assert.equal(lockedBy("t3", live({ t3: "down" })), null);
  assert.equal(reachable(items.providers!), false);
  assert.equal(reachable(items.t3!), true);
});

test("the first bot is locked until an AI account is connected; the steps after it are not", () => {
  const none = rail(state({ at: "providers", outcomes: { t3: "done" } }), live());
  assert.equal(none.providers!.sub, "None connected yet");
  assert.equal(none.bot!.status, "locked");
  assert.equal(none.bot!.sub, "Needs an AI account");
  assert.equal(none.app!.status, "next");
  const some = rail(state({ at: "providers", outcomes: { t3: "done" } }), live({ connected: ["Claude"] }));
  assert.equal(some.bot!.status, "next");
  assert.equal(some.providers!.sub, "1 connected");
  // not known yet is not "none": nothing locks before the list has been read
  assert.equal(lockedBy("bot", live({ providersKnown: false })), null);
});

test("a skipped step says so, in its own words, and the current locked bot step keeps its reason", () => {
  const items = rail(
    state({ at: "bot", outcomes: { t3: "done", providers: "skipped", app: "skipped", notify: "skipped" } }),
    live(),
  );
  assert.equal(items.providers!.sub, "Skipped · come back anytime");
  assert.equal(items.app!.sub, "Skipped · install anytime");
  assert.equal(items.notify!.sub, "Skipped · turn on anytime");
  assert.equal(items.bot!.status, "current");
  assert.equal(items.bot!.sub, "Needs an AI account");
});

test("done rows carry what they settled: the provider's name, the bot's, the install and the bell", () => {
  const done = state({
    at: "ready",
    outcomes: { t3: "done", providers: "done", bot: "done", app: "done", notify: "done" },
    botSlug: "atlas",
  });
  const items = rail(done, live({ connected: ["Claude"], botName: "Atlas", installed: true, notifying: true }));
  assert.equal(items.providers!.sub, "Claude connected");
  assert.equal(items.bot!.sub, "Atlas is ready");
  assert.equal(items.app!.sub, "Installed");
  assert.equal(items.notify!.sub, "Turned on");
});

test("the phone's progress and Home's words", () => {
  assert.deepEqual(progressOf(state({ at: "providers" })), { at: 2, total: 7 });
  assert.equal(leftLabel(state({ outcomes: { t3: "done", providers: "done" } })), "5 steps left");
  assert.equal(
    leftLabel(
      state({
        outcomes: { t3: "done", providers: "done", bot: "done", connect: "skipped", app: "done", notify: "skipped" },
      }),
    ),
    "1 step left",
  );
  assert.match(
    nextLine(state({ outcomes: { t3: "done", providers: "done", bot: "done" } }), live()),
    /Next: connect your tools \(optional\)\./,
  );
  assert.match(nextLine(state({ outcomes: { t3: "done" } }), live()), /connect an AI account/);
  assert.match(
    nextLine(state({ outcomes: { t3: "done" } }), live({ connected: ["Claude"] })),
    /check your AI accounts/,
  );
  assert.match(
    nextLine(state({ outcomes: { t3: "done", providers: "done" } }), live({ connected: ["Claude"] })),
    /first bot/,
  );
  assert.match(
    nextLine(state({ outcomes: { t3: "done", providers: "done", bot: "done", connect: "skipped" } }), live()),
    /install the app/,
  );
});

test("providerEvent: a provider that can run is cheered by name; the first list is not news", () => {
  const was = [provider()];
  const now = [provider({ signedIn: true, account: { email: "a@b.c", label: null, type: null } })];
  assert.deepEqual(providerEvent(was, now), { type: "connected", bubble: cheer("Claude") });
  assert.equal(providerEvent(null, now), null);
  assert.equal(providerEvent(now, now), null);
  assert.equal(cheer("Claude").title, "Claude's in. Nice!");
});

test("providerEvent: work starts, work ends quietly, a failure stumbles once, a cancel droops", () => {
  const idle = [provider()];
  const busy = [provider({ task: task() })];
  assert.deepEqual(providerEvent(idle, busy), { type: "working" });
  assert.deepEqual(providerEvent(busy, idle), { type: "rest" });
  const failed = [provider({ task: task({ phase: "failed", kind: "install" }) })];
  assert.deepEqual(providerEvent(busy, failed), { type: "failed", bubble: stumble("Claude", "install") });
  assert.equal(providerEvent(failed, failed), null, "the same failure is not news twice");
  const again = [provider({ task: task({ phase: "failed", kind: "install", startedAt: "2026-12-07T10:05:00.000Z" }) })];
  assert.equal(providerEvent(failed, again)?.type, "failed", "a new try that fails is");
  const cancelled = [provider({ task: task({ phase: "cancelled" }) })];
  assert.deepEqual(providerEvent(busy, cancelled), { type: "skip" });
  assert.equal(stumble("Cursor", "install").title, "Cursor didn't install.");
});

test("the summary says what is set and what was skipped, from what is true now", () => {
  const all = summaryOf(
    state({ at: "ready", outcomes: { t3: "done" } }),
    live({ connected: ["Claude"], botName: "Atlas", installed: true, notifying: false }),
    { account: "maria@example.com", botRole: "Personal assistant", botModel: "Claude Sonnet" },
  );
  assert.deepEqual(
    all.map((row) => [row.id, row.status]),
    [
      ["t3", "done"],
      ["providers", "done"],
      ["bot", "done"],
      ["connect", "skipped"],
      ["app", "done"],
      ["notify", "skipped"],
    ],
  );
  assert.equal(all[1]!.text, "maria@example.com");
  assert.equal(all[2]!.text, "Personal assistant · thinks with Claude Sonnet");
  assert.match(all[5]!.text, /Settings › Notifications/);
  assert.match(all[3]!.text, /Skipped\. Add them in Settings › Connectors\./);
  const none = summaryOf(state({ at: "ready" }), live(), { account: null, botRole: null, botModel: null });
  assert.deepEqual(
    none.map((row) => row.status),
    ["done", "skipped", "skipped", "skipped", "skipped", "skipped"],
  );
});
