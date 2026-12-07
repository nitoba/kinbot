// fork: what the app says when an update didn't stay: the toast ("Update undone: <why>. You're on v…") and the card in
// Settings → Updates, which keeps saying it. Pure text, then the card mounted in happy-dom.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv("update-outcome", (path) =>
  [
    `export { updateOutcome, undoneToast } from ${path("lib/fork/updateOutcome.ts")};`,
    `export { UpdateOutcome } from ${path("components/fork/UpdateOutcome.tsx")};`,
    `export { updateNoticeText } from ${path("components/RemoteAccess.tsx")};`,
  ].join("\n"),
);
const { h, mount, unmount } = env;
const { updateOutcome, undoneToast, UpdateOutcome, updateNoticeText } = env.mod as any;
after(() => env.close());

const rolledBack = {
  phase: "rolledBack",
  from: "0.2.0",
  to: "0.3.0",
  at: "2026-12-07T10:00:00Z",
  reason: "v0.3.0 didn't answer within 90 seconds",
  restored: true,
};

test("a rolled-back update says what happened, the version in use and that the data is as it was", () => {
  assert.deepEqual(updateOutcome(rolledBack, "0.2.0"), {
    kind: "undone",
    title: "Update undone",
    detail:
      "v0.3.0 didn't answer within 90 seconds. Kinbot is on v0.2.0 again, with your data as it was before the update.",
  });
});

test("a held-back update says why and that Kinbot stays where it is", () => {
  const held = {
    ...rolledBack,
    phase: "deferred",
    reason: "v0.3.0 needs T3 Code 0.2.0 or newer, and this is 0.1.14. Update T3 Code first.",
    restored: null,
  };
  const outcome = updateOutcome(held, "0.2.0");
  assert.equal(outcome.kind, "waiting");
  assert.equal(outcome.title, "v0.3.0 is waiting");
  assert.equal(
    outcome.detail,
    "v0.3.0 needs T3 Code 0.2.0 or newer, and this is 0.1.14. Update T3 Code first. Kinbot stays on v0.2.0 until then.",
  );
});

test("nothing to say when the update worked, is going, or is old news", () => {
  assert.equal(updateOutcome(null, "0.2.0"), null);
  assert.equal(updateOutcome({ ...rolledBack, phase: "done" }, "0.2.0"), null);
  assert.equal(updateOutcome({ ...rolledBack, phase: "verifying" }, "0.2.0"), null);
  assert.equal(
    updateOutcome(rolledBack, "0.3.0"),
    null,
    "running the version that was undone means it got installed after all",
  );
  assert.equal(updateOutcome(rolledBack, "0.4.0"), null, "a later version made it old news");
});

test("the toast after an automatic update names the reason and the version in use", () => {
  const notice = {
    kind: "rolledBack",
    version: "0.3.0",
    from: "0.2.0",
    url: "https://example.test",
    at: "x",
    reason: "v0.3.0 started, but it can't reach T3 Code (timed out)",
  };
  assert.equal(
    undoneToast(notice),
    "Update undone: v0.3.0 started, but it can't reach T3 Code (timed out). You're on v0.2.0.",
  );
  assert.equal(updateNoticeText(notice).text, undoneToast(notice));
  assert.equal(
    updateNoticeText({ ...notice, reason: undefined }).text,
    "Update undone: v0.3.0 didn't start. You're on v0.2.0.",
  );
  assert.equal(
    updateNoticeText({ ...notice, kind: "deferred", reason: "v0.3.0 needs T3 Code 0.2.0 or newer." }).text,
    "Update waiting: v0.3.0 needs T3 Code 0.2.0 or newer. You're on v0.2.0.",
  );
  assert.match(
    updateNoticeText({ ...notice, kind: "failed" }).text,
    /^Couldn't update to v0\.3\.0 automatically: .*You're on v0\.2\.0\.$/,
  );
});

test("the card shows the reason and goes away when there's nothing to say", async () => {
  await mount(h(UpdateOutcome, { last: rolledBack, running: "0.2.0" }));
  const card = env.window.document.querySelector('[data-testid="update-outcome"]');
  assert.ok(card);
  assert.equal(card!.getAttribute("role"), "status");
  assert.match(
    card!.textContent ?? "",
    /Update undone\. v0\.3\.0 didn't answer within 90 seconds\. Kinbot is on v0\.2\.0 again/,
  );
  await unmount();
  await mount(h(UpdateOutcome, { last: { ...rolledBack, phase: "done" }, running: "0.2.0" }));
  assert.ok(!env.window.document.querySelector('[data-testid="update-outcome"]'));
  await unmount();
});
