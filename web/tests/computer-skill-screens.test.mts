// (section 51) "Check and copy" for a bot somebody else may hear: the same sentence an offer to learn has, over the buttons.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("computer-skill-screens", (path) =>
  [
    `export { SkillsComputerReview } from ${path("components/kinbot/SkillsComputerReview.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h } = env;
const { SkillsComputerReview, useApp } = env.mod as any;
const realFetch = globalThis.fetch;
after(() => env.close());
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

const runs = {
  scripts: [],
  programs: 0,
  inline: [],
  hooks: false,
  allowedTools: null,
  network: false,
  partial: false,
  unread: { files: [], many: false },
};
const skill = { id: "a", name: "Bills", hash: "h", as: "bills", files: [], count: 1, runs, has: null };
const show = async (heard: boolean) => {
  useApp.setState({ bots: {} });
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        ready: [skill],
        failed: [],
        bot: { slug: "atlas", name: "Atlas", codex: false, never: false, heard },
      }),
      { headers: { "content-type": "application/json" } },
    )) as typeof fetch;
  await env.mount(
    h(SkillsComputerReview, {
      bot: { slug: "atlas", name: "Atlas" },
      skills: [{ id: "a", name: "Bills" }],
      onClose() {},
    }),
  );
  await env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
};

test("who may hear what is copied is said beside the yes, and only when somebody may", async () => {
  await show(true);
  assert.equal(document.querySelector("[data-heard]")?.textContent?.trim(), "Whoever talks with Atlas may hear this");
  await env.unmount();
  await show(false);
  assert.match(document.body.textContent!, /Bills/);
  assert.equal(document.querySelector("[data-heard]"), null);
});
