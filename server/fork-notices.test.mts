import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { restartNotice, restartNoticeDue, stoppedUnexpectedly, t3LinkNotice } from "./fork-notices.mts";

test("a pid file of a process that is gone means the last run was killed", async () => {
  const file = path.join(await mkdtemp(path.join(tmpdir(), "kinbot-notices-")), "gateway.pid");
  assert.equal(stoppedUnexpectedly(file, 10), false, "a first start has no file");
  await writeFile(file, "4242");
  assert.equal(
    stoppedUnexpectedly(file, 10, () => false),
    true,
  );
  assert.equal(
    stoppedUnexpectedly(file, 10, () => true),
    false,
    "that process is still running",
  );
  assert.equal(
    stoppedUnexpectedly(file, 4242, () => false),
    false,
    "our own pid is not a predecessor",
  );
  await writeFile(file, "not a pid");
  assert.equal(
    stoppedUnexpectedly(file, 10, () => false),
    false,
  );
});

test("the notices name Kinbot, share one tag per link and wait for nobody who is looking", () => {
  const lost = t3LinkNotice("lost");
  const back = t3LinkNotice("back");
  assert.equal(lost.tag, back.tag, "the return replaces the loss");
  assert.deepEqual([lost.kind, back.kind], ["failed", "finished"]);
  for (const notice of [lost, back, restartNotice()]) {
    assert.equal(notice.title, "Kinbot");
    assert.equal(notice.unlessWatching, true);
    assert.equal(notice.url, "/");
    assert.equal(notice.bot, undefined, "no bot or room: nothing for presence to match");
  }
});

test("a crash loop says it restarted once per half hour, not every few seconds", async () => {
  const stamp = path.join(await mkdtemp(path.join(tmpdir(), "kinbot-notices-")), "restart-notice.stamp");
  const t0 = Date.now();
  assert.equal(restartNoticeDue(stamp, t0), true, "the first restart is said");
  assert.equal(restartNoticeDue(stamp, t0 + 6_000), false, "systemd restarted it 6 s later: quiet");
  assert.equal(restartNoticeDue(stamp, t0 + 31 * 60_000), true, "a crash half an hour later is news again");
});
