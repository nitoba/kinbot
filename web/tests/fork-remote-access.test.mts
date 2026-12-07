// fork: a level only reaches this machine's T3, so the offer to continue a bot on another machine isn't made for a bot
// with a level of its own (the gateway refuses it with a 409 in any case, server/fork-remote-access.mts).
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{
  ChatBanners: unknown;
  access: typeof import("../src/lib/fork/access.ts");
  useApp: { setState: (patch: object) => void };
}>(
  "remote-access",
  (path) => `export { ChatBanners } from ${path("components/ChatBanners.tsx")};
             export * as access from ${path("lib/fork/access.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  await env.unmount();
});

const machine = (environmentId: string, over: object = {}) => ({
  environmentId,
  label: environmentId,
  local: false,
  status: "online",
  lastSeenAt: null,
  t3Version: null,
  threebotVersion: null,
  laptop: false,
  route: "direct",
  paired: true,
  lastError: null,
  ...over,
});
const here = machine("This machine", { environmentId: "env-here", label: "This machine", local: true, route: "local" });
const nas = machine("env-nas", { label: "NAS", status: "asleep" });
const bot = (extra: object = {}) => ({
  slug: "atlas",
  name: "Atlas",
  mainThreadId: "main",
  color: "green",
  activeEnvironmentId: "env-nas",
  ...extra,
});
const show = async (b: object, settings: object = { autoReview: true }) => {
  mod.useApp.setState({ machines: [here, nas], settings, offline: false });
  await env.mount(
    h(mod.ChatBanners, { bot: b, threadId: "main", data: { loaded: true }, isChild: false, offline: false }),
  );
};
const banner = () => document.body.textContent ?? "";

test("a bot on a sleeping machine is offered a continue on another one", async () => {
  await show(bot());
  assert.match(banner(), /NAS is asleep\. Continue talking to Atlas on/);
  assert.ok(env.buttonNamed(/Continue on/));
});

test("a bot with a level the default wouldn't give it is not offered one: it would run at the default there", async () => {
  await show(bot({ accessLevel: "ask-first" }));
  assert.doesNotMatch(banner(), /Continue talking/);
  assert.ok(env.buttonNamed(/Continue on/) === undefined);
});

test("a level the default does give doesn't block it, and the default itself decides", async () => {
  await show(bot({ accessLevel: "auto-review" }));
  assert.match(banner(), /Continue talking/);
  await env.unmount();
  await show(bot({ accessLevel: "full-access" }), { autoReview: false });
  assert.match(banner(), /Continue talking/, "Full access is the default here");
  await env.unmount();
  await show(bot({ accessLevel: "full-access" }), { autoReview: true });
  assert.doesNotMatch(banner(), /Continue talking/);
});

test("the helper reads the level and the default the way the gateway does", () => {
  const { levelBlocksRemote } = mod.access;
  assert.equal(levelBlocksRemote({ accessLevel: "ask-first" }, { autoReview: true }), true);
  assert.equal(levelBlocksRemote({ accessLevel: "auto-review" }, { autoReview: true }), false);
  assert.equal(levelBlocksRemote({ accessLevel: null }, { autoReview: true }), false);
  assert.equal(levelBlocksRemote({}, undefined), false);
});
