// fork: an access level only reaches this machine's T3 (server/fork-remote-access.mts), so Details doesn't offer "Move" to
// another machine for a bot with a level of its own, and says why. The gateway answers a move there with a 409 as well
// (scripts/fork-remote-access.test.mts); this is the part the person sees. Also: the warning that comes back when the
// access default changes while bots live on other machines.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("machine-section", (path) =>
  [
    `export { BotMachineSection } from ${path("components/Details.tsx")};`,
    `export { levelBlocksRemote, remoteMoveNote } from ${path("lib/fork/access.ts")};`,
    `export { saveSettings, useApp } from ${path("store.ts")};`,
    `export { api } from ${path("lib/api.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount } = env;
const { BotMachineSection, levelBlocksRemote, remoteMoveNote, saveSettings, useApp, api } = env.mod as any;
after(() => env.close());
afterEach(() => unmount());

const machine = (environmentId: string, label: string, extra: Record<string, unknown> = {}) => ({
  environmentId,
  label,
  local: false,
  status: "online",
  lastSeenAt: null,
  t3Version: null,
  threebotVersion: null,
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

test("a bot with a level the default wouldn't give isn't offered a move to another machine, and the line says why", async () => {
  await section(bot({ accessLevel: "ask-first" }));
  assert.ok(moveButton() === undefined, "no Move button"); // a boolean: a failing assert never prints a DOM element
  assert.ok(destinations() === null, "and no machine to pick");
  assert.match(
    document.body.textContent ?? "",
    /Atlas is set to Ask first, which only works on this machine for now\. Set it to the default to move it\./,
  );
});

test("a bot with a level that is already on another machine can only come back to this one", async () => {
  await section(bot({ accessLevel: "full-access", activeEnvironmentId: "env-nas", environmentId: "env-nas" }));
  assert.ok(moveButton(), "it can be moved back");
  const shown = destinations() ?? "";
  assert.match(shown, /Studio/);
  assert.doesNotMatch(shown, /Air M5/, "not to a third machine");
  assert.match(document.body.textContent ?? "", /which only works on this machine for now/);
});

test("a level the default already gives doesn't block anything", async () => {
  await section(bot({ accessLevel: "full-access" }), { autoReview: false });
  assert.ok(moveButton());
  assert.doesNotMatch(document.body.textContent ?? "", /only works on this machine/);
  await unmount();
  await section(bot({ accessLevel: "auto-review" }), { autoReview: true });
  assert.ok(moveButton(), "Auto-review is what the default gives here");
});

test("levelBlocksRemote is one rule for the server and the app, and the note is null when nothing is held back", () => {
  assert.equal(levelBlocksRemote({ accessLevel: "ask-first" }, { autoReview: true }), true);
  assert.equal(levelBlocksRemote({ accessLevel: "full-access" }, { autoReview: false }), false);
  assert.equal(levelBlocksRemote({}, { autoReview: true }), false);
  assert.equal(levelBlocksRemote({ accessLevel: "nonsense" }, { autoReview: true }), false);
  assert.equal(remoteMoveNote({ name: "Atlas" }, { autoReview: true }), null);
  assert.match(
    remoteMoveNote({ name: "Atlas", accessLevel: "full-access" }, { autoReview: true }),
    /set to Full access/,
  );
});

beforeEach(() => useApp.setState({ toast: null }));

test("the warning that comes back from a settings save reaches the person, and doesn't end up in the settings", async () => {
  const warning =
    "Atlas runs on another machine, so the new access default doesn't reach it: it keeps its old access there until it is moved back to this machine.";
  const request = mock.method(api, "saveSettings", async () => ({
    autoReview: true,
    userName: "Sam",
    remoteAccessWarning: warning,
  }));
  try {
    await saveSettings({ autoReview: true });
    assert.equal(useApp.getState().toast, warning, "shown in the app's notice");
    assert.deepEqual(useApp.getState().settings, { autoReview: true, userName: "Sam" }, "the warning isn't a setting");
    request.mock.mockImplementation(async () => ({ autoReview: false, userName: "Sam" }));
    useApp.setState({ toast: null });
    await saveSettings({ autoReview: false });
    assert.equal(useApp.getState().toast, null, "no warning, no notice");
  } finally {
    request.mock.restore();
  }
});
