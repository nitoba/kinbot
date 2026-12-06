// fork: a face's motion follows status transitions, once (Guide · Characters). Waiting glances, a failing face shakes
// one time and then sits still, a run that finishes gets one cheer and goes back to idle. Nothing replays on a render,
// and reduced motion drops the shake and the cheer (the badge still says it).
import assert from "node:assert/strict";
import { after, afterEach, mock, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{
  Avatar: unknown;
  StatusFace: unknown;
  engineState: (state: string) => string;
  shakesOnChange: (previous: string | undefined, next: string) => boolean;
  cheerOnChange: (previous: string | undefined, next: string, run: object | null, now: number) => string | null;
  SHAKE_MS: number;
  CELEBRATE_AFTER_MS: number;
  CHEER_MS: number;
  useApp: { setState: (patch: object) => void };
}>(
  "face-motion",
  (path) => `export { Avatar } from ${path("components/Avatar.tsx")};
             export { StatusFace } from ${path("components/fork/StatusFace.tsx")};
             export { engineState, shakesOnChange, cheerOnChange, SHAKE_MS } from ${path("lib/fork/faceMotion.ts")};
             export { CELEBRATE_AFTER_MS, CHEER_MS } from ${path("lib/avatarActivity.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  mock.timers.reset();
  reduced = false;
  await env.unmount();
  mod.useApp.setState({ threads: {}, shellPending: false });
});

let reduced = false;
env.window.matchMedia = globalThis.matchMedia = ((media: string) => ({
  media,
  matches: reduced && media.includes("prefers-reduced-motion: reduce"),
  addEventListener() {},
  removeEventListener() {},
})) as unknown as typeof globalThis.matchMedia;

const wait = (ms: number) =>
  env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
const bot = { shape: "ball", color: "green" };
const avatar = (state: string) => h(mod.Avatar, { ...bot, size: 36, state });
const status = (value: string, extra: Record<string, unknown> = {}) =>
  h(mod.StatusFace, { bot, size: 36, status: value, threadId: "t1", ...extra });
const iso = (ms: number) => new Date(ms).toISOString();
/** The thread's shell as T3 sends it when its run ends: how it ended, and when it started and stopped. */
const runEnded = (runStatus: string, workedMs = 5_000, endedAgo = 0) =>
  env.act(async () => {
    const end = Date.now() - endedAgo;
    mod.useApp.setState({
      threads: {
        t1: {
          id: "t1",
          status: runStatus,
          activityRunStatus: runStatus,
          latestRunStartedAt: iso(end - workedMs),
          latestRunCompletedAt: iso(end),
        },
      },
    });
  });
const wrapper = () => document.querySelector<HTMLElement>(".kin-face")!;
const shaking = () => wrapper().getAttribute("data-face-shake") !== null;
const stateNow = () => wrapper().getAttribute("data-avatar-state");

test("the engine pose: waiting glances (not the bouncing alert), failed sits sad", () => {
  assert.equal(mod.engineState("waiting"), "curious");
  assert.equal(mod.engineState("notifying"), "curious");
  assert.equal(mod.engineState("failed"), "sad");
  assert.equal(mod.engineState("alerting"), "sad");
  for (const state of ["idle", "working", "thinking", "sleeping", "happy", "celebrate"])
    assert.equal(mod.engineState(state), state, `${state} keeps the engine's own`);
});

test("the pose is on the face, while data-avatar-state keeps the state the surface asked for", async () => {
  await env.mount(avatar("waiting"));
  assert.equal(stateNow(), "waiting");
  assert.equal(wrapper().getAttribute("data-avatar-pose"), "curious");
  await env.render(avatar("failed"));
  assert.equal(wrapper().getAttribute("data-avatar-pose"), "sad");
});

test("a shake is for moving into failure only", () => {
  assert.ok(mod.shakesOnChange("working", "failed"));
  assert.ok(mod.shakesOnChange("idle", "alerting"));
  assert.ok(!mod.shakesOnChange(undefined, "failed"), "a face that mounts failed does not shake");
  assert.ok(!mod.shakesOnChange("failed", "alerting"), "already failed");
  assert.ok(!mod.shakesOnChange("working", "waiting"));
});

test("a face shakes once as it fails, then stays still", async () => {
  await env.mount(avatar("working"));
  assert.ok(!shaking());
  await env.render(avatar("failed"));
  assert.ok(shaking(), "the shake starts with the change");
  await env.render(avatar("failed"));
  assert.ok(shaking(), "a re-render does not restart or stop it");
  await wait(mod.SHAKE_MS + 80);
  assert.ok(!shaking(), "one short shake, then still");
  await env.render(avatar("failed"));
  await wait(20);
  assert.ok(!shaking(), "and a later render does not shake again");
  await env.render(avatar("working"));
  await env.render(avatar("failed"));
  assert.ok(shaking(), "a new failure shakes again");
});

test("a face that is already failed on its first render does not shake", async () => {
  await env.mount(avatar("failed"));
  assert.ok(!shaking());
});

test("leaving failure cuts the shake short", async () => {
  await env.mount(avatar("idle"));
  await env.render(avatar("failed"));
  await env.render(avatar("working"));
  assert.ok(!shaking(), "the shake ends with the failure");
});

test("reduced motion: no shake, the badge still says failed", async () => {
  reduced = true;
  await env.mount(h(mod.Avatar, { ...bot, size: 36, state: "working", badge: true }));
  await env.render(h(mod.Avatar, { ...bot, size: 36, state: "failed", badge: true }));
  assert.ok(!shaking());
  assert.equal(document.querySelector(".kin-face-badge")?.getAttribute("data-kind"), "failed");
});

test("the cheer is for a run that completes: working to idle, once, sized by the run's own length", () => {
  const now = 10_000_000;
  const run = (ended: string, workedMs: number, endedAgo = 0) => ({
    status: ended,
    latestRunStartedAt: iso(now - endedAgo - workedMs),
    latestRunCompletedAt: iso(now - endedAgo),
  });
  assert.equal(mod.cheerOnChange("working", "idle", run("completed", 5_000), now), "happy");
  assert.equal(
    mod.cheerOnChange("working", "idle", run("completed", mod.CELEBRATE_AFTER_MS), now),
    "celebrate",
    "a run that already ran long before the face mounted still celebrates",
  );
  for (const ended of ["interrupted", "cancelled", "failed"])
    assert.equal(mod.cheerOnChange("working", "idle", run(ended, 5_000), now), null, `${ended}: no cheer`);
  assert.equal(mod.cheerOnChange("working", "idle", null, now), null, "no thread to say it completed: no cheer");
  assert.equal(
    mod.cheerOnChange("working", "idle", run("completed", 5_000, mod.CHEER_MS + 1), now),
    null,
    "a run that completed long ago is not this change",
  );
  for (const next of ["failed", "waiting", "sleeping", "working"])
    assert.equal(mod.cheerOnChange("working", next, run("completed", 9e9), now), null, next);
  assert.equal(mod.cheerOnChange("idle", "idle", run("completed", 1), now), null);
  assert.equal(mod.cheerOnChange(undefined, "idle", run("completed", 1), now), null, "a face that mounts idle");
});

test("a completed run cheers, then the face goes back to idle by itself", async () => {
  await env.mount(status("working", { cheerMs: 120 }));
  assert.equal(stateNow(), "working");
  await runEnded("completed");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "happy", "the one-shot");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "happy", "a re-render does not end or restart it");
  await wait(200);
  assert.equal(stateNow(), "idle", "back to idle");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(20);
  assert.equal(stateNow(), "idle", "and it does not cheer again");
});

test("a long run earns the bigger celebration, though the face mounted near its end", async () => {
  await env.mount(status("working", { cheerMs: 120 }));
  await runEnded("completed", mod.CELEBRATE_AFTER_MS + 1);
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "celebrate");
});

test("a run the user stopped does not cheer", async () => {
  await env.mount(status("working", { cheerMs: 120 }));
  await runEnded("interrupted");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "idle");
});

test("a status face with no thread cannot know its run completed, so it does not cheer", async () => {
  await env.mount(status("working", { cheerMs: 120, threadId: undefined }));
  await env.render(status("idle", { cheerMs: 120, threadId: undefined }));
  await wait(10);
  assert.equal(stateNow(), "idle");
});

test("a status that lands with the shell snapshot is the face's first render: no shake", async () => {
  // Like every list, the status comes from the store, so it changes in the same render as the snapshot flag.
  const useApp = mod.useApp as unknown as <T>(pick: (s: { threads: Record<string, unknown> }) => T) => T;
  const Row = () => h(mod.StatusFace, { bot, size: 36, status: useApp((s) => (s.threads.t1 ? "failed" : "idle")) });
  mod.useApp.setState({ shellPending: true });
  await env.mount(h(Row));
  assert.equal(stateNow(), "idle");
  await env.act(async () => {
    mod.useApp.setState({ shellPending: false, threads: { t1: { id: "t1", status: "failed" } } });
  });
  assert.equal(stateNow(), "failed");
  assert.ok(!shaking(), "a bot already failed when the page opened does not shake");
  await env.act(async () => {
    mod.useApp.setState({ threads: {} });
  });
  await env.act(async () => {
    mod.useApp.setState({ threads: { t1: { id: "t1", status: "failed" } } });
  });
  assert.ok(shaking(), "a failure after that shakes as usual");
});

test("a run that fails or waits does not cheer", async () => {
  await env.mount(status("working", { cheerMs: 120 }));
  await env.render(status("failed", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "failed");
  await env.render(status("working", { cheerMs: 120 }));
  await env.render(status("waiting", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "waiting");
});

test("reduced motion: no cheer", async () => {
  reduced = true;
  await env.mount(status("working", { cheerMs: 120 }));
  await runEnded("completed");
  await env.render(status("idle", { cheerMs: 120 }));
  await wait(10);
  assert.equal(stateNow(), "idle");
});

test("a status face wears the badge its status says, and none when idle", async () => {
  await env.mount(status("waiting"));
  assert.equal(document.querySelector(".kin-face-badge")?.getAttribute("data-kind"), "waiting");
  await env.render(status("idle"));
  await wait(200);
  assert.ok(!document.querySelector(".kin-face-badge"));
  await env.render(status("working", { badge: false }));
  assert.ok(!document.querySelector(".kin-face-badge"), "badge can be left off");
});
