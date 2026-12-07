// fork: what the app opens on while the first-run guide's state is on its way (docs/design/ROUND-APP.md, R6). An install that
// already ran must open on its shell at once, with no wait on the gateway's answer about the guide; the guide takes the place of
// the shell only when the gateway says it is active; a guide that breaks has a way into the app; and a gateway that can't save a
// pause, a finish or a dismiss doesn't bring the guide back. The gateway is the test's `fetch`. Never `assert.equal` on a DOM node.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { applyOnboarding, parseAction, seedState, type OnboardingState } from "../../shared/fork-onboarding.mts";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("first-run", (path) =>
  [
    `export { FirstRun } from ${path("components/fork/FirstRun.tsx")};`,
    `export { FinishSetup } from ${path("components/fork/FinishSetup.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { storeShared } from ${path("store/context.ts")};`,
    `export { setProviders, resetProvidersForTest } from ${path("lib/fork/providers.ts")};`,
    `export { loadOnboarding, onboard, receiveOnboarding, resetOnboardingForTest, useOnboardingStore } from ${path("lib/fork/onboarding.ts")};`,
  ].join("\n"),
);
const { h, mod, click, buttonNamed, flush } = env;
const { FirstRun, FinishSetup, useApp, storeShared, setProviders, resetProvidersForTest } = mod as any;
const { loadOnboarding, onboard, receiveOnboarding, resetOnboardingForTest, useOnboardingStore } = mod as any;
after(() => env.close());

const globals = globalThis as Record<string, any>;
const realFetch = globals.fetch;
const realMedia = env.window.matchMedia;
let server: OnboardingState;
let posted: unknown[];
let failPosts: boolean;
let clock: number;
/** How the gateway answers a read: at once, never, or when told. */
let reads: "now" | "never" | "held";
let reading: Array<{ signal?: AbortSignal }>;
/** Answers the read that is held, with what the gateway holds now. */
let release: () => void;

const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
/** The app, with Home's resume card in it. */
const shell = () => h("div", { "data-testid": "shell" }, "the app", h(FinishSetup));
const guideUp = () => !!document.querySelector("[data-testid=onboarding]");
const shellUp = () => !!document.querySelector("[data-testid=shell]");
const waiting = () => /Loading Bot/.test(document.body.textContent ?? "");
const stored = () => useOnboardingStore.getState().state as OnboardingState;
const mount = async () => {
  await env.mount(h(FirstRun, null, shell()));
  await env.act(async () => void (await flush(), await flush()));
};

beforeEach(() => {
  resetOnboardingForTest();
  resetProvidersForTest();
  server = seedState("existing", 1);
  posted = [];
  failPosts = false;
  clock = 1_000;
  reads = "now";
  reading = [];
  storeShared.copied = false;
  globals.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (url === "/api/onboarding" && method === "GET") {
      reading.push({ signal: init.signal ?? undefined });
      if (reads === "never")
        return new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      if (reads === "held") return new Promise((resolve) => (release = () => resolve(json(200, { state: server }))));
      return json(200, { state: server });
    }
    if (url === "/api/onboarding" && method === "POST") {
      posted.push(JSON.parse(String(init.body)));
      if (failPosts) return json(500, { error: "No space left on device." });
      const action = parseAction(JSON.parse(String(init.body))) as ReturnType<typeof parseAction> & { value: any };
      if ("error" in action) return json(400, { error: action.error });
      server = applyOnboarding(server, action.value, (clock += 10));
      return json(200, { state: server });
    }
    if (url === "/api/providers") return json(200, { providers: [] });
    return json(404, { error: "Not found" });
  }) as typeof fetch;
  env.window.matchMedia = ((query: string) => {
    const list = realMedia.call(env.window, query);
    return new Proxy(list, {
      get: (target, key) => {
        if (key === "matches") return query.includes("reduce");
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }) as typeof realMedia;
  useApp.setState({ connection: "open", offline: false, providers: [], settings: { userName: "Maria" }, bots: {} });
});
afterEach(async () => {
  await env.unmount();
  globals.fetch = realFetch;
  env.window.matchMedia = realMedia;
  storeShared.copied = false;
});

// ---------- an install that already ran ----------

test("a boot from the saved copy draws the shell at once, even when the gateway never answers about the guide", async () => {
  storeShared.copied = true;
  reads = "never";
  await mount();
  assert.ok(shellUp(), "the shell is there while the answer is out");
  assert.ok(!waiting(), "no loading screen");
  assert.ok(!guideUp());
  assert.equal(useOnboardingStore.getState().loaded, false, "and the state is still unknown");
});

test("a boot from the saved copy opens the guide when the answer that comes says it is active", async () => {
  storeShared.copied = true;
  server = seedState("new", 1);
  reads = "held";
  await mount();
  assert.ok(shellUp());
  await env.act(async () => (release(), await flush()));
  assert.ok(guideUp(), "the guide takes over");
  assert.ok(!shellUp());
});

test("a boot from the saved copy stays on the shell when the guide is done", async () => {
  storeShared.copied = true;
  await mount();
  assert.ok(shellUp());
  assert.ok(!guideUp());
  assert.equal(useOnboardingStore.getState().loaded, true);
});

// ---------- a fresh install ----------

test("a boot with no copy waits, in the neutral frame, for the one answer, then opens the guide when it is active", async () => {
  server = seedState("new", 1);
  reads = "held";
  await mount();
  assert.ok(waiting(), "no copy: the neutral frame, not the shell");
  assert.ok(!shellUp());
  await env.act(async () => (release(), await flush()));
  assert.ok(guideUp());
  assert.ok(!waiting());
});

test("a boot with no copy opens the shell when the gateway says the guide is done", async () => {
  await mount();
  assert.ok(shellUp());
  assert.ok(!waiting());
});

// ---------- a gateway that doesn't answer ----------

test("the read carries a timeout, and a gateway that doesn't answer in time means the shell", async () => {
  reads = "never";
  await env.act(async () => void (await loadOnboarding(20)));
  assert.equal(reading.length, 1);
  assert.ok(reading[0]!.signal, "the request can be aborted");
  assert.equal(useOnboardingStore.getState().loaded, true);
  assert.equal(stored(), null);
  await env.mount(h(FirstRun, null, shell()));
  assert.ok(shellUp());
  assert.ok(!waiting());
});

// ---------- a guide that breaks ----------

test("a guide that throws offers Open Kinbot, which opens the app for this session and saves nothing", async () => {
  server = seedState("new", 1);
  const quiet = console.error;
  console.error = () => {};
  try {
    // A provider list the guide can't read makes the page throw every time it draws.
    setProviders([null], true);
    await mount();
    assert.ok(buttonNamed("Try again"), "the generic way back is still there");
    const open = buttonNamed("Open Kinbot");
    assert.ok(open, "and a way into the app");
    await env.act(async () => resetProvidersForTest()); // the app's own cards read the list too
    await click(open);
    assert.ok(shellUp());
    assert.ok(!guideUp());
    assert.deepEqual(posted, [], "the gateway keeps the guide where it was");
    assert.equal(stored().status, "active");
  } finally {
    console.error = quiet;
  }
});

// ---------- a gateway that can't save ----------

test("a pause the gateway can't save stays paused for the session, says so, and a later read doesn't undo it", async () => {
  server = seedState("new", 1);
  await mount();
  assert.ok(guideUp());
  failPosts = true;
  await env.act(async () => void (await onboard({ op: "pause" })));
  assert.equal(stored().status, "paused", "kept here");
  assert.ok(!guideUp(), "the person is out of the guide");
  assert.ok(shellUp());
  assert.match(document.querySelector("[data-testid=onboarding-note]")?.textContent ?? "", /Couldn't save that/);
  await env.act(async () => void (await loadOnboarding(), await flush()));
  assert.equal(stored().status, "paused", "the gateway's older state doesn't bring the guide back");
  await env.act(async () => receiveOnboarding({ ...server }));
  assert.equal(stored().status, "paused");
});

test("a finish and a dismiss the gateway can't save stay in effect too", async () => {
  server = seedState("new", 1);
  await mount();
  failPosts = true;
  await env.act(async () => void (await onboard({ op: "finish" })));
  assert.equal(stored().status, "done");
  assert.ok(shellUp());
  assert.ok(!guideUp());
  resetOnboardingForTest();
  server = seedState("new", 1);
  await env.act(async () => void (await loadOnboarding()));
  await env.act(async () => void (await onboard({ op: "pause" })));
  await env.act(async () => void (await onboard({ op: "dismiss" })));
  assert.equal(stored().status, "done");
});

test("what another device did after the failure wins over the held state", async () => {
  server = seedState("new", 1);
  await mount();
  failPosts = true;
  await env.act(async () => void (await onboard({ op: "pause" })));
  assert.equal(stored().status, "paused");
  await env.act(async () => receiveOnboarding(applyOnboarding(server, { op: "finish" }, 90_000)));
  assert.equal(stored().status, "done");
  await env.act(async () => receiveOnboarding(applyOnboarding(stored(), { op: "restart" }, 95_000)));
  assert.equal(stored().status, "active", "not held any more");
});

test("the person acting again builds on what they see, and a saved action is the gateway's answer again", async () => {
  server = seedState("new", 1);
  await mount();
  failPosts = true;
  await env.act(async () => void (await onboard({ op: "pause" })));
  failPosts = false;
  await click(buttonNamed("Continue setup"));
  await env.act(async () => void (await flush(), await flush()));
  assert.equal(stored().status, "active", "resume works from the held pause");
  assert.equal(useOnboardingStore.getState().note, null);
});
