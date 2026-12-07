// fork: an access level only reaches this machine's T3, so what puts a bot on another machine must not hand it a mode the
// bot's level didn't choose. The pieces the gateway's three remote paths (create, adopt, failover) use.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import {
  assertRemoteAllowed,
  createLocalEnvironmentId,
  isRemoteBot,
  levelBlocksRemote,
  remoteDefaultWarning,
  runtimeModeFor,
} from "./fork-remote-access.mts";

const auto = { autoReview: true };
const open = { autoReview: false };

test("a thread made for a bot starts at its level's mode, else at the default's", () => {
  assert.equal(runtimeModeFor({ accessLevel: "ask-first" }, auto), "approval-required", "a bot set to Ask first");
  assert.equal(
    runtimeModeFor({ accessLevel: "ask-first" }, open),
    "approval-required",
    "whatever the global switch says",
  );
  assert.equal(runtimeModeFor({ accessLevel: "full-access" }, auto), "full-access");
  assert.equal(runtimeModeFor({}, auto), "auto", "no level: the default");
  assert.equal(runtimeModeFor({}, open), "full-access", "no level, default set to Full access");
  assert.equal(runtimeModeFor({ accessLevel: "nonsense" }, auto), "auto", "a bad value is no level at all");
});

test("only a level the default wouldn't give blocks a move to another machine", () => {
  assert.equal(levelBlocksRemote({ accessLevel: "ask-first" }, auto), true);
  assert.equal(levelBlocksRemote({ accessLevel: "full-access" }, auto), true);
  assert.equal(levelBlocksRemote({ accessLevel: "auto-review" }, auto), false, "that is what the default gives");
  assert.equal(levelBlocksRemote({ accessLevel: "full-access" }, open), false, "and here the default is Full access");
  assert.equal(levelBlocksRemote({}, auto), false);
});

test("a bot set to Ask first is refused with 409 and a reason, not moved to run at the default", () => {
  assert.throws(
    () => assertRemoteAllowed({ name: "Atlas", accessLevel: "ask-first" }, auto),
    (error: Error & { status?: number; code?: string }) => {
      assert.equal(error.status, 409);
      assert.equal(error.code, "remote-access-level");
      assert.match(error.message, /Atlas is set to Ask first/);
      assert.match(error.message, /Set it to the default first, or keep it here/);
      return true;
    },
  );
  assert.doesNotThrow(() => assertRemoteAllowed({ name: "Atlas", accessLevel: "auto-review" }, auto));
  assert.doesNotThrow(() => assertRemoteAllowed({ name: "Atlas" }, auto));
});

test("a bot is on another machine when its active environment isn't this one's", () => {
  const here = "env-here";
  assert.equal(isRemoteBot({}, here), false, "no placement: here");
  assert.equal(isRemoteBot({ environmentId: "local" }, here), false);
  assert.equal(isRemoteBot({ environmentId: here }, here), false, "this machine's own id");
  assert.equal(isRemoteBot({ environmentId: "env-nas" }, here), true);
  assert.equal(
    isRemoteBot({ environmentId: "local", activeEnvironmentId: "env-nas" }, here),
    true,
    "failed over to the NAS",
  );
  assert.equal(isRemoteBot({ environmentId: "env-nas", activeEnvironmentId: here }, here), false, "failed back here");
  assert.equal(isRemoteBot({}, null), false);
});

test("while this machine's id is unknown a bot is taken for local: its level must still reach T3, and a change must not be refused", () => {
  // A local bot can carry this machine's real id as its environment, and the id is unknown while T3 doesn't answer.
  assert.equal(isRemoteBot({ environmentId: "env-here" }, null), false, "the id it was made with");
  assert.equal(isRemoteBot({ environmentId: "env-nas" }, null), false, "can't tell it from here, so here");
  assert.equal(isRemoteBot({ activeEnvironmentId: "env-nas" }, ""), false, "an empty id is unknown too");
  assert.equal(isRemoteBot({ environmentId: "env-nas" }, "env-here"), true, "known: another machine");
});

test("after the default changes, bots on other machines that follow it are named; the rest aren't", () => {
  const bots = [
    { name: "Atlas", environmentId: "env-nas" },
    { name: "Beta", environmentId: "env-air" },
    { name: "Gamma", environmentId: "env-mini" },
    { name: "Local", environmentId: "local" },
    { name: "Own", environmentId: "env-nas", accessLevel: "ask-first" },
    { name: "Hidden", environmentId: "env-nas", hidden: true },
  ];
  assert.equal(remoteDefaultWarning(bots, "env-here", auto, auto), null, "the default's mode didn't change");
  const warning = remoteDefaultWarning(bots, "env-here", auto, open)!;
  assert.match(
    warning,
    /^Atlas, Beta and 1 more run on other machines/,
    "own level, hidden and local bots aren't counted",
  );
  assert.match(warning, /keep their old access there until they are moved back to this machine/);
  assert.match(
    remoteDefaultWarning([bots[0], bots[3]], "env-here", auto, open)!,
    /^Atlas runs on another machine, so the new access default doesn't reach it/,
  );
  assert.match(
    remoteDefaultWarning(bots.slice(0, 2), "env-here", open, auto)!,
    /^Atlas and Beta run on other machines/,
  );
  assert.equal(
    remoteDefaultWarning([bots[3], bots[4]], "env-here", auto, open),
    null,
    "no bot on another machine follows it",
  );
  assert.equal(
    remoteDefaultWarning(bots, null, auto, open),
    null,
    "this machine's id unknown: nobody is taken for remote",
  );
});

test("this machine's id is kept while T3 doesn't answer, so a local bot never looks remote", async () => {
  let clock = 0;
  let answers: Array<string | null | "throw"> = ["env-here"];
  const reads: number[] = [];
  const local = createLocalEnvironmentId({
    ttlMs: 1000,
    now: () => clock,
    read: async () => {
      reads.push(clock);
      const next = answers.shift() ?? null;
      if (next === "throw") throw new Error("T3 is down");
      return next;
    },
  });
  assert.equal(local.last(), null, "nothing known yet");
  assert.equal(await local(), "env-here");
  assert.equal(await local(), "env-here", "kept for the ttl: T3 isn't asked again");
  assert.deepEqual(reads, [0]);
  clock = 5000; // expired, and T3 doesn't answer now
  answers = [null];
  assert.equal(await local(), "env-here", "the last id it gave, not null");
  answers = ["throw"];
  assert.equal(await local(), "env-here", "an error reads the same");
  assert.equal(local.last(), "env-here");
  // The bot made here keeps looking local through the outage, and a bot on the NAS keeps looking remote.
  assert.equal(isRemoteBot({ environmentId: "env-here" }, await local()), false);
  assert.equal(isRemoteBot({ environmentId: "env-nas" }, await local()), true);
  // A machine that has never heard from T3 isn't remembered as having no id: the next call asks again.
  const asked: number[] = [];
  const fresh = createLocalEnvironmentId({
    read: async () => {
      asked.push(1);
      return null;
    },
  });
  assert.equal(await fresh(), null);
  assert.equal(await fresh(), null);
  assert.equal(asked.length, 2, "asked twice");
});

test("the gateway reads this machine's id through that helper, for the access reconciler and the routes alike", async () => {
  const source = await readFile(new URL("./gateway.mts", import.meta.url), "utf8");
  assert.match(source, /const readLocalEnvironmentId = createLocalEnvironmentId\(\{/);
  assert.match(source, /async function localEnvironmentId\(\) \{\s*return readLocalEnvironmentId\(\);\s*\}/);
  assert.match(
    source,
    /isRemote: async \(slug\) => \{[^}]*isRemoteBot\(bot, await localEnvironmentId\(\)\.catch\(\(\) => null\)\)/,
  );
});
