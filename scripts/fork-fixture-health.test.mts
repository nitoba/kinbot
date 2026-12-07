// fork: the Health page against the real gateway and the fake T3 (issues #69 and #70): the report the gateway serves, the rows a
// machine with a 6 GB T3 database, a command outside the service's PATH and a full disk produces, the one-row read, and an action
// through the real routes. The machine is the fixture's: its T3 folder is under the fixture's root, never the real ~/.t3.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;
const GiB = 1024 ** 3;

test(
  "the gateway's report names each problem in words, measures the data, and answers within the deadline",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "health" });
    try {
      const started = Date.now();
      const { status, body } = await fixture.request("/api/health/report?fresh=1");
      assert.equal(status, 200);
      assert.ok(Date.now() - started < 6000, "the whole report arrives within one deadline, not a sum of them");
      const rows: Record<string, Json> = Object.fromEntries(body.checks.map((row: Json) => [row.id, row]));

      // #69: the provider's command is where a terminal finds it and the service doesn't.
      const claude = rows["provider:claudeAgent"];
      assert.equal(claude.state, "problem");
      assert.match(
        claude.message,
        /Claude's command \(claude\) is in ~\/\.bun\/bin, but Kinbot's background service can't see that folder/,
      );
      assert.equal(claude.action.id, "fix-path");
      assert.ok(claude.action.param.endsWith("/home/.bun/bin"));
      assert.equal(rows["provider:codex"].state, "ok");
      assert.equal(rows["provider:antigravity"].action.id, "install");
      assert.ok(!rows["provider:cursor"], "a provider that is turned off is not a problem");
      assert.equal(rows.t3.state, "ok");
      assert.equal(
        rows.service.state,
        "warn",
        "a gateway started from a terminal says it stops when the window closes",
      );
      assert.ok(rows.push && rows.remote);

      // #70: the sizes are on the report, the fixture's own, and the limits turned them amber and red.
      assert.equal(rows["data-t3"].meter.value, 6 * GiB);
      assert.equal(rows["data-t3"].state, "warn");
      assert.equal(rows["data-t3"].needsYou, true);
      assert.ok(rows["data-t3"].detail.includes(fixture.root), "measured inside the fixture, not the real ~/.t3");
      assert.equal(rows["data-wal"].meter.value, 300 * 1024 ** 2);
      assert.equal(rows["data-wal"].action.id, "checkpoint-t3");
      assert.ok(rows["data-kinbot"].meter.value > 0);
      assert.equal(rows.memory.state, "warn");
      assert.ok(rows.memory.meter.value > 10_000_000);
      assert.equal(rows.disk.state, "problem");
      assert.deepEqual(
        body.checks
          .filter((row: Json) => row.needsYou && row.state !== "ok")
          .map((row: Json) => row.id)
          .toSorted(),
        ["data-kinbot", "data-t3", "data-wal", "disk", "memory"],
      );

      // One row, asked on its own.
      const one = await fixture.request(`/api/health/checks/${encodeURIComponent("provider:codex")}`);
      assert.equal(one.status, 200);
      assert.equal(one.body.id, "provider:codex");
      assert.equal((await fixture.request("/api/health/checks/nope")).status, 404);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a WAL checkpoint through the real route is recorded, and a bad action is refused",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "health" });
    try {
      const refused = await fixture.request("/api/health/actions/delete-everything", "POST", {});
      assert.equal(refused.status, 404);
      // The fixture's "T3 database" is a sparse file, not a database: the checkpoint fails the way a damaged file would, and says so.
      const t3 = await fixture.request("/api/health/actions/checkpoint-t3", "POST", {});
      assert.equal(t3.status, 409);
      assert.ok(t3.body.error);
      const kinbot = await fixture.request("/api/health/actions/checkpoint-kinbot", "POST", {});
      assert.equal(kinbot.status, 200, JSON.stringify(kinbot.body));
      assert.match(kinbot.body.message, /The log went from/);
      const report = (await fixture.request("/api/health/report?fresh=1")).body;
      assert.deepEqual(
        report.checkpoints.map((entry: Json) => [entry.db, entry.by, entry.ok]),
        [
          ["t3", "person", false],
          ["kinbot", "person", true],
        ],
        "both are written down, the failed one too",
      );
    } finally {
      await fixture.close();
    }
  },
);
