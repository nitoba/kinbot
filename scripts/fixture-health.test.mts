// The Health page against the real gateway and the fake T3 (issues #69 and #70): the report the gateway serves, the rows a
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
        /Claude's command \(claude\) is in ~[\\/]\.bun[\\/]bin, but Kinbot's background service can't see that folder/,
      );
      // Windows' service starts from a script the installer writes, so there the row says to write it again.
      const windows = process.platform === "win32";
      assert.equal(claude.action.id, windows ? "guide" : "fix-path");
      if (!windows) assert.ok(claude.action.param.endsWith("/home/.bun/bin"));
      assert.equal(rows["provider:codex"].state, "ok");
      assert.equal(rows["provider:antigravity"].action.id, "install");
      assert.ok(!rows["provider:cursor"], "a provider that is turned off is not a problem");
      assert.equal(rows.t3.state, "ok");
      assert.equal(
        rows.service.state,
        "warn",
        "a gateway started from a terminal says it stops when the window closes",
      );
      assert.equal(rows.push.state, "warn", "no device gets notifications: amber, with its Set up button");
      assert.equal(rows.remote.state, "optional", "off is a fine choice: muted, never counted");
      assert.equal(rows.remote.action.id, "open-remote");
      for (const row of body.checks as Json[]) {
        if (row.state === "ok") assert.ok(!row.action, `${row.id}: a ✓ has no button`);
        if (row.state === "warn" || row.state === "problem") assert.ok(row.action, `${row.id}: needs something to do`);
      }

      // #70: the sizes are on the report, the fixture's own, and the limits turned them amber and red.
      assert.equal(rows["data-t3"].meter.value, 6 * GiB);
      assert.equal(rows["data-t3"].state, "warn");
      assert.equal(rows["data-t3"].needsYou, true);
      assert.ok(rows["data-t3"].detail.includes(fixture.root), "measured inside the fixture, not the real ~/.t3");
      assert.match(
        rows["data-t3"].message,
        /working log has grown to 300 MB/,
        "T3's log is part of T3's row, measured by its size",
      );
      assert.equal(rows["data-t3"].action.id, "guide", "T3's row has a guide, never a button that touches T3's files");
      assert.ok(body.checks.every((row: Json) => !String(row.action?.id).includes("t3")));
      assert.ok(rows["data-kinbot"].meter.value > 0);
      assert.equal(rows.memory.state, "warn");
      assert.ok(rows.memory.meter.value > 10_000_000);
      assert.equal(rows.disk.state, "problem");
      assert.deepEqual(
        body.checks
          .filter((row: Json) => row.needsYou && row.state !== "ok")
          .map((row: Json) => row.id)
          .toSorted(),
        ["data-kinbot", "data-t3", "disk", "memory"],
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
  "a WAL checkpoint of Kinbot's own log through the real route is recorded; nothing offers T3's; the data actions are for this computer",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "health" });
    try {
      const refused = await fixture.request("/api/health/actions/delete-everything", "POST", {});
      assert.equal(refused.status, 404);
      const t3 = await fixture.request("/api/health/actions/checkpoint-t3", "POST", {});
      assert.equal(t3.status, 404, "there is no action on the engine's database");
      const kinbot = await fixture.request("/api/health/actions/checkpoint-kinbot", "POST", {});
      assert.equal(kinbot.status, 200, JSON.stringify(kinbot.body));
      assert.match(kinbot.body.message, /The log went from/);
      const report = (await fixture.request("/api/health/report?fresh=1")).body;
      assert.deepEqual(
        report.checkpoints.map((entry: Json) => [entry.db, entry.by, entry.ok]),
        [["kinbot", "person", true]],
      );
      // The gateway's real remote test (a tunnel's, a proxy's or Tailscale's header): the data and service actions are refused.
      for (const [action, header] of [
        ["trim-kinbot", "cf-connecting-ip"],
        ["backup-kinbot", "x-forwarded-for"],
        ["checkpoint-kinbot", "tailscale-user-login"],
        ["fix-path", "cf-ray"],
      ]) {
        const response = await fetch(`${fixture.url}/api/health/actions/${action}`, {
          method: "POST",
          headers: { "content-type": "application/json", [header]: "100.64.0.9" },
          body: "{}",
        });
        assert.equal(response.status, 403, `${action} with ${header}`);
      }
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a default install with a device subscribed: remote access off is optional and adds nothing to what needs a look",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "basic" });
    try {
      const subscribe = await fixture.request("/api/push/subscribe", "POST", {
        subscription: { endpoint: "http://127.0.0.1:9/push", keys: { p256dh: "p".repeat(24), auth: "a".repeat(12) } },
      });
      assert.equal(subscribe.status, 200, JSON.stringify(subscribe.body));
      const { body } = await fixture.request("/api/health/report?fresh=1");
      const rows: Record<string, Json> = Object.fromEntries(body.checks.map((row: Json) => [row.id, row]));
      assert.equal(rows.push.state, "ok");
      assert.equal(rows.remote.state, "optional");
      const looks = body.checks
        .filter((row: Json) => row.state === "warn" || row.state === "problem")
        .map((row: Json) => row.id);
      // The only thing left is the fixture itself running from a window, not as a service.
      assert.deepEqual(looks, ["service"]);
    } finally {
      await fixture.close();
    }
  },
);
