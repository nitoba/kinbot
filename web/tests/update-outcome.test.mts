// What the app says when an update didn't stay: the toast ("Update undone: <why>. You're on v…") and the card in
// Settings → Updates, which keeps saying it. Pure text, then the card mounted in happy-dom.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("update-outcome", (path) =>
  [
    `export { updateOutcome, undoneToast } from ${path("lib/kinbot/updateOutcome.ts")};`,
    `export { UpdateOutcome } from ${path("components/kinbot/UpdateOutcome.tsx")};`,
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
    code: "t3-incompatible",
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

test("an update held back until T3 Code answers says it tries again by itself", () => {
  const outcome = updateOutcome(
    {
      ...rolledBack,
      phase: "deferred",
      code: "t3-down",
      reason: "Kinbot's engine isn't answering, so v0.3.0 waits until it does",
      restored: null,
    },
    "0.2.0",
  );
  assert.equal(outcome.kind, "waiting");
  assert.equal(
    outcome.detail,
    "Kinbot's engine isn't answering, so v0.3.0 waits until it does. Kinbot stays on v0.2.0 and tries again when its engine answers.",
  );
});

test("an update that stopped for good doesn't say it is waiting: it says nothing was installed and how to try again", () => {
  for (const code of ["download-failed", "backup-failed", "interrupted"]) {
    const outcome = updateOutcome(
      {
        ...rolledBack,
        phase: "deferred",
        code,
        reason: "the database couldn't be backed up (disk full)",
        restored: null,
      },
      "0.2.0",
    );
    assert.equal(outcome.kind, "failed", code);
    assert.equal(outcome.title, "v0.3.0 wasn't installed", code);
    assert.equal(
      outcome.detail,
      "The database couldn't be backed up (disk full). Kinbot stays on v0.2.0 and won't try v0.3.0 again on its own. Update from Settings → Updates when you want to try again.",
      code,
    );
    assert.ok(!/waiting|until then|again when/i.test(`${outcome.title} ${outcome.detail}`), code);
  }
  // A held-back update from a gateway that doesn't say why is not promised a retry.
  assert.equal(updateOutcome({ ...rolledBack, phase: "deferred", restored: null }, "0.2.0").kind, "failed");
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

test("the card for an update that stopped for good says so, with its own look", async () => {
  await mount(
    h(UpdateOutcome, {
      last: {
        ...rolledBack,
        phase: "deferred",
        code: "download-failed",
        reason: "Couldn't download (HTTP 404)",
        restored: null,
      },
      running: "0.2.0",
    }),
  );
  const card = env.window.document.querySelector('[data-testid="update-outcome"]');
  assert.equal(card?.getAttribute("data-kind"), "failed");
  assert.match(card?.textContent ?? "", /v0\.3\.0 wasn't installed\. Couldn't download \(HTTP 404\)\./);
  await unmount();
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
