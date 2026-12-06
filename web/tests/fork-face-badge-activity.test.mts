// fork: the badge on the faces that act out a thread (the sidebar rail and list, the chat header, the hover card). It is
// read from the same activity as the pose, so a surface that keeps waiting calm still shows the hand, and what this
// browser is typing never reads as the bot working.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{ ActivityAvatar: unknown; Face: unknown; useApp: { setState: (patch: object) => void } }>(
  "face-badge-activity",
  (path) => `export { ActivityAvatar } from ${path("components/ActivityAvatar.tsx")};
             export { Face } from ${path("components/fork/HomeParts.tsx")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  await env.unmount();
  mod.useApp.setState({ threads: {}, threadData: {}, shellPending: false });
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

test("on page load, the snapshot's first reading is the face's first render: no pop, no shake", async () => {
  // The app opens with the bots before T3's shell snapshot: every face reads idle until it lands.
  mod.useApp.setState({ shellPending: true });
  const long = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
  await env.mount(
    h("div", null, [
      face({ key: "a", threadId: "asleep", status: null, badge: true }),
      face({ key: "b", threadId: "broken", status: null, badge: true }),
    ]),
  );
  assert.ok(!badge(), "nothing to say yet");
  await env.act(async () => {
    mod.useApp.setState({
      shellPending: false,
      threads: {
        asleep: { id: "asleep", createdAt: long, latestUserMessageAt: long },
        broken: { id: "broken", createdAt: long, status: "failed" },
      },
    });
  });
  const chips = [...document.querySelectorAll<HTMLElement>(".kin-face-badge")];
  assert.deepEqual(
    chips.map((chip) => chip.getAttribute("data-kind")),
    ["sleeping", "failed"],
  );
  assert.ok(
    chips.every((chip) => chip.getAttribute("data-pop") === null),
    "no badge pops for what was already so",
  );
  assert.ok(!document.querySelector("[data-face-shake]"), "and the failed bot does not shake");
});

test("after the snapshot, a real change still pops and shakes", async () => {
  await env.act(async () => {
    mod.useApp.setState({ threads: { t1: { id: "t1", createdAt: new Date().toISOString(), status: "running" } } });
  });
  await env.mount(face({ status: null, badge: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "working");
  await env.act(async () => {
    mod.useApp.setState({ threads: { t1: { id: "t1", createdAt: new Date().toISOString(), status: "failed" } } });
  });
  assert.equal(badge()?.getAttribute("data-kind"), "failed");
  assert.notEqual(badge()?.getAttribute("data-pop"), null, "the new kind pops");
  assert.ok(document.querySelector("[data-face-shake]"), "the face shakes once");
});

// The share of the drawing box the body spans, from the engine's own path.
const bodySpan = () => {
  const svg = document.querySelector("svg")!;
  const d = svg.querySelector("[data-figure] path")!.getAttribute("d")!;
  const xs = [...d.matchAll(/[MQ](-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[1]));
  return (Math.max(...xs) - Math.min(...xs)) / Number(svg.getAttribute("viewBox")!.split(" ")[2]);
};
const homeBot = { slug: "beta", name: "Beta", shape: "clover", color: "orange", mainThreadId: "t1" };

test("a working bot on Home is drawn full size, even while its run streams in", async () => {
  // Home watches the running threads, so their items load and the activity becomes one of the engine's folded effects.
  const now = new Date().toISOString();
  await env.act(async () => {
    mod.useApp.setState({
      threads: { t1: { id: "t1", createdAt: now, status: "running", activityRunStatus: "running", activeRunId: "r1" } },
      threadData: {
        t1: {
          loaded: true,
          items: {},
          runs: { r1: { id: "r1", ordinal: 1, status: "running" } },
          requests: {},
          subagents: {},
        },
      },
    });
  });
  await env.mount(h(mod.Face, { bot: homeBot, mood: "working", size: 44, live: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "working");
  assert.ok(bodySpan() > 0.75, `the body fills the face (${bodySpan().toFixed(2)})`);
  await wait(600);
  assert.ok(bodySpan() > 0.75, `and stays that way (${bodySpan().toFixed(2)})`);
});

test("a Home face whose bot's run failed wears the failed badge, as the sidebar does", async () => {
  await env.act(async () => {
    mod.useApp.setState({ threads: { t1: { id: "t1", createdAt: new Date().toISOString(), status: "failed" } } });
  });
  await env.mount(h(mod.Face, { bot: homeBot, mood: "failed", size: 44, live: true }));
  assert.equal(badge()?.getAttribute("data-kind"), "failed");
  await env.unmount();
  await env.mount(face({ status: "failed", badge: true, badgeSurface: "sidebar" }));
  assert.equal(badge()?.getAttribute("data-kind"), "failed", "the sidebar's face says the same");
});
