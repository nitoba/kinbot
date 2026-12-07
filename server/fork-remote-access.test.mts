// fork: an access level only reaches this machine's T3, so what puts a bot on another machine must not hand it a mode the
// bot's level didn't choose. The pieces the gateway's three remote paths (create, adopt, failover) use.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertRemoteAllowed, isRemoteBot, levelBlocksRemote, runtimeModeFor } from "./fork-remote-access.mts";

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
  assert.equal(isRemoteBot({ environmentId: "env-nas" }, null), true, "this machine's id unknown");
  assert.equal(isRemoteBot({}, null), false);
});
