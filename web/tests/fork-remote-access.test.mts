// fork: a level travels with a bot (server/fork-access.mts reaches the other machine's T3), so the offer to continue a
// bot on another machine is made whatever its level.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{
  ChatBanners: unknown;
  useApp: { setState: (patch: object) => void };
}>(
  "remote-access",
  (path) => `export { ChatBanners } from ${path("components/ChatBanners.tsx")};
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
  kinbotVersion: null,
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

test("a bot with a level of its own is offered a continue on another machine too: the level goes with it", async () => {
  await show(bot({ accessLevel: "ask-first" }));
  assert.match(banner(), /Continue talking/);
  assert.ok(env.buttonNamed(/Continue on/));
});
