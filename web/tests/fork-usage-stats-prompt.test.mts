// fork: "Share anonymous usage stats?" does not open over the first experience. After "Skip setup for now" a fresh install used to
// meet it over Home. The prompt now waits for the guide to be done for good, and never opens in the session that ended it.
// The real prompt is mounted in happy-dom with the gateway answered by the test; assertions read text and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

type Status = "active" | "paused" | "done";
type Mod = {
  UsageStatsPrompt: unknown;
  statsPromptMayOpen: (facts: { loaded: boolean; status: Status | null; sawGuide: boolean }) => boolean;
  useOnboardingStore: { setState: (patch: object) => void };
  useApp: { setState: (patch: object) => void };
};
const env = await forkEnv<Mod>(
  "usage-stats-prompt",
  (path) => `export { UsageStatsPrompt } from ${path("components/UsageStats.tsx")};
             export { statsPromptMayOpen } from ${path("lib/fork/usageStatsPrompt.ts")};
             export { useOnboardingStore } from ${path("lib/fork/onboarding.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(async () => {
  await env.close();
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async () =>
    Response.json({
      asked: false,
      blockedBy: null,
      endpoint: "https://stats.example",
      enabled: false,
      installId: "x",
    })) as typeof fetch;
  mod.useApp.setState({ dialog: null });
  mod.useOnboardingStore.setState({ state: null, loaded: false });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

const guide = (status: Status) =>
  mod.useOnboardingStore.setState({ state: { status, at: "ready", outcomes: {}, updatedAt: 1 }, loaded: true });
const asking = () => document.body.textContent!.includes("Share anonymous usage stats?");
const mountPrompt = async () => {
  await env.mount(h(mod.UsageStatsPrompt));
  await env.act(async () => void (await env.flush()));
};

test("the rule: only when the guide has answered, is not in progress or paused, and this session did not show it", () => {
  const may = mod.statsPromptMayOpen;
  assert.equal(may({ loaded: false, status: null, sawGuide: false }), false, "the guide has not answered yet");
  assert.equal(may({ loaded: true, status: "active", sawGuide: true }), false, "mid-guide");
  assert.equal(may({ loaded: true, status: "paused", sawGuide: true }), false, "after Skip setup for now");
  assert.equal(may({ loaded: true, status: "done", sawGuide: true }), false, "the session that ended the guide");
  assert.equal(may({ loaded: true, status: "done", sawGuide: false }), true, "a later session");
  assert.equal(may({ loaded: true, status: null, sawGuide: false }), true, "an install with no guide asks as before");
});

test("after Skip setup for now (guide paused) the question does not open over Home", async () => {
  guide("paused");
  await mountPrompt();
  assert.ok(!asking());
});

test("while the guide is active the question does not open either", async () => {
  guide("active");
  await mountPrompt();
  assert.ok(!asking());
});

test("an install whose guide is long done is asked, once, in a later session", async () => {
  guide("done");
  await mountPrompt();
  assert.ok(asking());
});

test("the session that skipped and then finished the guide is not asked", async () => {
  guide("paused");
  await mountPrompt();
  await env.act(async () => {
    guide("done");
    await env.flush();
  });
  assert.ok(!asking(), "the first experience is not interrupted by the end of the guide");
});

test("the question waits for the guide's answer", async () => {
  await mountPrompt();
  assert.ok(!asking());
  await env.act(async () => {
    guide("done");
    await env.flush();
  });
  assert.ok(asking());
});
