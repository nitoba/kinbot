// fork: spend caps against the real gateway and the fake T3 (issues #55 and #56): what the gateway shows for a bot's spend, and
// that a cap's pause leaves the fake T3's scheduler in the state the caps say (routines off, the running run interrupted, nothing
// else touched), that a webhook can't fire a routine the cap holds, and that raising the limit or Continue anyway turns back on
// only what the cap turned off.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;

test(
  "a cap pauses a bot against T3's scheduler, and lifting it puts the scheduler back",
  { timeout: 90000 },
  async () => {
    const fixture = await createFixture({ scenario: "spend" });
    try {
      const t3 = async (): Promise<Json> =>
        (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/interactions`)).json();
      const enabled = async () => Object.fromEntries((await t3()).tasks.map((task: Json) => [task.id, task.enabled]));
      const before = await enabled();
      assert.equal(before["routine-papers"], false, "the person switched this one off before anything happened");

      // The first read of a screen that shows money (`?fresh=1`) starts the usage pass; the figures are there once it has read the
      // threads. The app's background watch asks for no pass: a person with no cap costs T3 nothing.
      const quiet = (await fixture.request("/api/spend")).body;
      assert.equal(quiet.bots?.alpha?.month.turns ?? 0, 0, "a plain read doesn't start a usage pass");
      let spend: Json = {};
      for (let attempt = 0; attempt < 30 && (spend.bots?.alpha?.month.turns ?? 0) < 7; attempt++) {
        spend = (await fixture.request("/api/spend?fresh=1")).body;
        if ((spend.bots?.alpha?.month.turns ?? 0) < 7) await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      assert.equal(spend.pricedModels, 1, "the price comes from T3's own settings");
      assert.ok(Math.abs(spend.bots.alpha.month.usd - 14.715) < 1e-9, JSON.stringify(spend.bots.alpha));
      assert.equal(spend.bots.dev.month.usd, 0);
      assert.equal(
        spend.bots.dev.month.unpricedTokens,
        spend.bots.dev.month.tokens,
        "no price: cost unknown, tokens kept",
      );
      assert.ok(spend.runs["routine-brief"]["run-brief-3"].usd > 2, "a routine run has its own cost");

      // 100%: the bot is paused, its routines are off in T3, its running run is interrupted. Others are not touched.
      const paused = (await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: 12 })).body;
      assert.equal(paused.caps["bot:alpha"].state.phase, "paused");
      const held = await enabled();
      assert.equal(held["routine-brief"], false);
      assert.equal(held["routine-sweep"], false);
      for (const id of ["routine-backups", "routine-health", "routine-bills"])
        assert.equal(held[id], before[id], `${id} belongs to another bot`);
      assert.deepEqual((await t3()).interrupted, [
        { threadId: "thread-routine-sweep", runId: "run-thread-routine-sweep-1" },
      ]);

      // The scheduler and the gateway's own state agree: every routine a paused cap names is off in T3.
      const state = (await fixture.request("/api/spend")).body.caps["bot:alpha"];
      assert.equal(state.state.phase, "paused");

      // A webhook is a way in that T3's schedule doesn't guard: it is refused for a routine the cap holds, and only for one.
      const hook = await fixture.request("/api/webhooks/routine-brief", "POST");
      assert.equal(hook.status, 409);
      const other = await fixture.request("/api/webhooks/routine-backups", "POST");
      assert.notEqual(other.status, 409, "another bot's routine reaches T3 as it always did");

      // Raising the limit lifts the pause and turns back on exactly what was turned off.
      const lifted = (await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: 50 })).body;
      assert.equal(lifted.caps["bot:alpha"].state.phase, "ok");
      assert.deepEqual(await enabled(), before);

      // Continue anyway does the same, and the cap stays quiet.
      await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: 12 });
      assert.equal((await enabled())["routine-brief"], false);
      const continued = (await fixture.request("/api/spend/caps/bot%3Aalpha/continue", "POST")).body;
      assert.equal(continued.caps["bot:alpha"].state.phase, "continued");
      assert.deepEqual(await enabled(), before);

      // 80%: alpha has spent $14.72, so a $17 limit is at 87%. The warning is one standing item until the person has seen it,
      // seeing it is remembered for the period, and a new limit starts the warning over.
      await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: null });
      const warned = (await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: 17 })).body;
      assert.equal(warned.caps["bot:alpha"].state.phase, "warned");
      assert.equal(warned.caps["bot:alpha"].warnSeenAt, undefined);
      const seen = (await fixture.request("/api/spend/caps/bot%3Aalpha/seen", "POST")).body;
      assert.equal(typeof seen.caps["bot:alpha"].warnSeenAt, "string");
      const again = (await fixture.request("/api/spend/caps/bot%3Aalpha/seen", "POST")).body;
      assert.equal(again.caps["bot:alpha"].warnSeenAt, seen.caps["bot:alpha"].warnSeenAt, "seen twice is seen once");
      const raised = (await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: 18 })).body;
      assert.equal(raised.caps["bot:alpha"].state.phase, "warned", "still at 82%");
      assert.equal(raised.caps["bot:alpha"].warnSeenAt, undefined, "a new limit starts the warning over");
      assert.equal((await fixture.request("/api/spend/caps/bot%3Anobody/seen", "POST")).status, 404);
      assert.deepEqual(await enabled(), before, "a warning touches no routine");

      // A limit that isn't a number of dollars is refused.
      assert.equal((await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: -1 })).status, 400);
      assert.equal((await fixture.request("/api/spend/caps/bot%3Anobody", "PUT", { limitUsd: 5 })).status, 404);
    } finally {
      await fixture.close();
    }
  },
);
