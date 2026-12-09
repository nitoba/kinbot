// fork: an access level travels with a bot (the reconciler reaches the other machine's T3, server/fork-access.mts), so
// Details offers "Move" to any online machine whatever the bot's level. Also: saving the access default says nothing
// about bots on other machines any more.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("machine-section", (path) =>
  [
    `export { BotMachineSection } from ${path("components/Details.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount } = env;
const { BotMachineSection, useApp } = env.mod as any;
after(() => env.close());
afterEach(() => unmount());

const machine = (environmentId: string, label: string, extra: Record<string, unknown> = {}) => ({
  environmentId,
  label,
  local: false,
  status: "online",
  lastSeenAt: null,
  t3Version: null,
  kinbotVersion: null,
  laptop: false,
  route: "direct",
  paired: true,
  lastError: null,
  ...extra,
});
const MACHINES = [
  machine("env-studio", "Studio", { local: true, route: "local" }),
  machine("env-nas", "NAS"),
  machine("env-air", "Air M5"),
];
const bot = (extra: Record<string, unknown> = {}) => ({
  slug: "atlas",
  name: "Atlas",
  mainThreadId: "thread-atlas",
  environmentId: "local",
  adopted: false,
  ...extra,
});
const section = async (atlas: Record<string, unknown>, settings: Record<string, unknown> = { autoReview: true }) => {
  useApp.setState({ machines: MACHINES, settings });
  await mount(h(BotMachineSection, { bot: atlas }));
};
const moveButton = () =>
  [...document.querySelectorAll("button")].find((button) => /Move|Moving/.test(button.textContent ?? ""));
const destinations = () => {
  const list = document.querySelector('[aria-label="Destination machine"]') as HTMLElement | null;
  return list?.textContent ?? null;
};

test("a bot with no level of its own can be moved to any other online machine", async () => {
  await section(bot());
  assert.ok(moveButton(), "the Move button is there");
  assert.match(destinations() ?? "", /NAS/);
  assert.doesNotMatch(document.body.textContent ?? "", /only works on this machine/);
});

test("a bot with a level of its own is offered a move to any other online machine, with no warning", async () => {
  await section(bot({ accessLevel: "ask-first" }));
  assert.ok(moveButton(), "the Move button is there");
  assert.match(destinations() ?? "", /NAS/);
  assert.doesNotMatch(document.body.textContent ?? "", /only works on this machine/);
});

test("a bot with a level that is on another machine can be moved to a third one, or back", async () => {
  await section(bot({ accessLevel: "full-access", activeEnvironmentId: "env-nas", environmentId: "env-nas" }));
  assert.ok(moveButton());
  assert.match(destinations() ?? "", /Studio/, "this machine is offered");
  assert.doesNotMatch(document.body.textContent ?? "", /only works on this machine/);
});
