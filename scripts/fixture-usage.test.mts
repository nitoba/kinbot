// Usage and limits against the real gateway and the fake T3 (issue #290): the facts it reads out of the ledger, the choices it
// keeps and refuses, the unit the spend view carries, and that where a limit warns and pauses is the person's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;

test(
  "choices are kept and refused, the facts come from the ledger, and a limit pauses where the person chose",
  { timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "spend" });
    try {
      // The ledger is read by the first screen that shows money; wait until the pass has the threads.
      let plan: Json = {};
      for (let attempt = 0; attempt < 30 && (plan.facts?.makers?.claude?.monthTokens ?? 0) < 5_000_000; attempt++) {
        plan = (await fixture.request("/api/plan-usage?fresh=1")).body;
        if ((plan.facts?.makers?.claude?.monthTokens ?? 0) < 5_000_000)
          await new Promise((done) => setTimeout(done, 1000));
      }
      assert.deepEqual(plan.settings, { unit: "percent", warnAt: 80, pauseAt: 100, plans: {}, apiLimits: {} });
      assert.equal(plan.rate.source === "default" || plan.rate.usdBrl > 1, true);
      assert.ok(Math.abs(plan.facts.makers.claude.monthUsd - 14.715) < 1e-9, "Atlas's priced month, from T3's price");
      assert.equal(
        plan.facts.makers.other.monthUnpricedTokens > 0,
        true,
        "Dev's model has no price: tokens, never dollars",
      );
      assert.equal(plan.facts.weekDays.length, 7);
      assert.deepEqual(plan.facts.bots.map((bot: Json) => bot.bot).toSorted(), ["alpha", "dev"]);

      // Anything that isn't a choice is refused whole.
      for (const body of [
        { unit: "gold" },
        { warnAt: 99 },
        { pauseAt: 50 },
        { warnAt: 90, pauseAt: 90 },
        { plans: { x: { amount: -1, currency: "USD" } } },
      ]) {
        const refused = await fixture.request("/api/plan-usage", "PUT", body);
        assert.equal(refused.status, 400, JSON.stringify(body));
      }
      assert.equal(
        (await fixture.request("/api/plan-usage")).body.settings.unit,
        "percent",
        "a refused patch changes nothing",
      );

      // The unit travels with the spend view, so every screen that writes money has it.
      const saved = await fixture.request("/api/plan-usage", "PUT", {
        unit: "usd",
        plans: { claudeAgent: { amount: 20, currency: "USD" } },
      });
      assert.equal(saved.status, 200);
      const spend = (await fixture.request("/api/spend")).body;
      assert.deepEqual(spend.display?.unit, "usd");
      assert.equal(spend.display.planUsd, 20);

      // A limit of $16 against Atlas's $14.72 is at 92%: warned at the default 80%, and not paused at 100%.
      const warned = (await fixture.request("/api/spend/caps/bot%3Aalpha", "PUT", { limitUsd: 16 })).body;
      assert.equal(warned.caps["bot:alpha"].state.phase, "warned");

      // The person moves the pause line to 90%: 90% of $16 is $14.40, which Atlas has passed, so it waits.
      await fixture.request("/api/plan-usage", "PUT", { pauseAt: 90 });
      let phase = "";
      for (let attempt = 0; attempt < 20 && phase !== "paused"; attempt++) {
        phase = (await fixture.request("/api/spend")).body.caps["bot:alpha"].state.phase;
        if (phase !== "paused") await new Promise((done) => setTimeout(done, 500));
      }
      assert.equal(phase, "paused", "the limit pauses at the share the person chose");

      // Putting it back doesn't un-pause: only the person lifts a pause.
      await fixture.request("/api/plan-usage", "PUT", { pauseAt: 100 });
      assert.equal((await fixture.request("/api/spend")).body.caps["bot:alpha"].state.phase, "paused");
    } finally {
      await fixture.close();
    }
  },
);
