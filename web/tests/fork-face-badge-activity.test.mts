// fork: the badge on the faces that act out a thread (the sidebar rail and list, the chat header, the hover card). It is
// read from the same activity as the pose, so a surface that keeps waiting calm still shows the hand, and what this
// browser is typing never reads as the bot working.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{ ActivityAvatar: unknown; useApp: { setState: (patch: object) => void } }>(
  "face-badge-activity",
  (path) => `export { ActivityAvatar } from ${path("components/ActivityAvatar.tsx")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  await env.unmount();
  mod.useApp.setState({ threads: {}, threadData: {} });
});

const face = (props: Record<string, unknown>) =>
  h(mod.ActivityAvatar, { shape: "ball", color: "green", size: 36, threadId: "t1", ...props });
const badge = () => document.querySelector<HTMLElement>(".kin-face-badge");
const stateNow = () => document.querySelector(".kin-face")!.getAttribute("data-avatar-state");
const wait = (ms: number) =>
  env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

test("a face that acts out a thread wears the badge for what it is doing", async () => {
  const cases: [string, string | null][] = [
    ["working", "working"],
    ["waiting", "waiting"],
    ["failed", "failed"],
    ["idle", null],
  ];
  for (const [status, kind] of cases) {
    await env.mount(face({ status, badge: true }));
    assert.equal(badge()?.getAttribute("data-kind") ?? null, kind, status);
    await env.unmount();
  }
});

test("a face with no badge prop wears none, whatever it is doing", async () => {
  await env.mount(face({ status: "working" }));
  assert.notEqual(stateNow(), "idle", "the face is busy");
  assert.ok(!badge());
});

test("a surface that keeps the face calm still shows the hand", async () => {
  await env.mount(face({ status: "waiting", quietWaiting: true, badge: true }));
  assert.equal(stateNow(), "idle", "the pose stays calm");
  assert.equal(badge()?.getAttribute("data-kind"), "waiting", "and the badge says what is true");
});

test("a bot that has been quiet for hours wears the moon", async () => {
  const long = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  await env.act(async () => {
    mod.useApp.setState({ threads: { t1: { id: "t1", createdAt: long, latestUserMessageAt: long } } });
  });
  await env.mount(face({ status: "idle", badge: true }));
  assert.equal(stateNow(), "sleeping");
  assert.equal(badge()?.getAttribute("data-kind"), "sleeping");
});

test("the badge follows the thread as its status changes", async () => {
  await env.mount(face({ status: "working", badge: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "working");
  await env.render(face({ status: "waiting", badge: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "waiting");
  await env.render(face({ status: "idle", badge: true }));
  await wait(200);
  assert.ok(!badge(), "the status ended: the badge left");
});
