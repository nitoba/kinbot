// (#296, #299) The routines scenario's checks and nights against the real gateway and the fake T3: the brief's History says
// "Nothing new" for the runs its check held, "the check failed" and what it found before the others, and why a run ran late;
// the digest's missed run says the computer was asleep; Health says this computer usually sleeps at routine time, until
// "Keep the computer awake" is on (the fixture's hold never touches the real computer's sleep).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;

const until = async <T,>(read: () => Promise<T>, done: (value: T) => boolean, what: string): Promise<T> => {
  let value = await read();
  for (let i = 0; i < 80 && !done(value); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    value = await read();
  }
  assert.ok(done(value), `waited for ${what}`);
  return value;
};

test(
  "routines scenario: a check's held runs, a late run and a missed night, and Health's sleep notice",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "routines" });
    try {
      const history = async (task: string) => (await fixture.request(`/api/routine-history?task=${task}`)).body;
      const brief = await until(
        () => history("routine-brief"),
        (body: Json) => body.rows.filter((row: Json) => row.source === "execution").length >= 4,
        "the brief's runs",
      );
      const held = brief.rows.filter((row: Json) => row.status === "nothing_new");
      assert.deepEqual(
        held.map((row: Json) => [row.source, row.threadId, row.runId]),
        [
          ["check", null, null],
          ["check", null, null],
        ],
        "two runs the check held: no conversation, no run",
      );
      const checked = brief.rows.filter((row: Json) => row.meta?.check).map((row: Json) => row.meta.check.outcome);
      assert.deepEqual(checked.toSorted(), ["failed", "new"], "the runs it let go say what it found");
      const late = brief.rows.find((row: Json) => row.meta?.late);
      assert.equal(late?.meta.late.why.kind, "offline", "the late run waited for the internet");

      const digest = await until(
        () => history("routine-digest"),
        (body: Json) => body.rows.some((row: Json) => row.status === "missed"),
        "the digest's missed run",
      );
      assert.equal(digest.rows.find((row: Json) => row.status === "missed").meta.why.kind, "asleep");

      const checks = (await fixture.request("/api/routine-checks")).body;
      assert.deepEqual(
        [checks.tasks["routine-brief"].on, checks.tasks["routine-brief"].week, checks.awake.supported, checks.awake.on],
        [true, { checked: 4, quiet: 2 }, process.platform !== "win32", false],
      );
      if (process.platform === "win32") return; // nothing holds Windows' sleep yet, so Health has no button to offer

      const sleepRow = async () =>
        ((await fixture.request("/api/health/report?fresh=1")).body.checks as Json[]).find(
          (row) => row.id === "routine-sleep",
        );
      const notice = await until(sleepRow, (row) => !!row, "the sleep notice");
      assert.deepEqual([notice.state, notice.action.id], ["warn", "open-keep-awake"]);
      assert.match(notice.message, /2 routines/);

      const on = await fixture.request("/api/keep-awake", "PUT", { on: true });
      assert.equal(on.body.awake.on, true);
      await until(sleepRow, (row) => !row, "the notice to go once the computer is kept awake");
    } finally {
      await fixture.close();
    }
  },
);
