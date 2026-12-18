// The spend scenario's turns, seeded at a fixed clock (#334): the turns this month's numbers count stay in the month and no
// later than now, on the month's first days, in the middle, and on its last day, so fixture-spend and fixture-usage check the
// same totals on every day.
import assert from "node:assert/strict";
import { test } from "node:test";
import { seedSpend } from "./fixture-spend.mts";

const HISTORY = new Set(["atlas-old-1", "atlas-old-2", "dev-old-1"]);
const CLOCKS = [
  "2026-12-01T00:30:00Z", // the 1st, before 9:00: "a day ago" would be last month
  "2026-12-01T15:00:00Z",
  "2026-12-02T03:00:00Z",
  "2026-12-03T23:59:00Z",
  "2026-12-14T00:30:00Z", // a Monday's first hours (#307)
  "2026-12-16T12:00:00Z",
  "2026-12-31T23:59:59Z", // the last day of a month
  "2027-02-28T10:00:00Z",
  "2028-02-29T01:00:00Z",
];

const seed = (now: number) => {
  const threads = [
    { id: "thread-alpha", updatedAt: new Date(now - 30 * 86_400_000).toISOString() },
    { id: "thread-dev" },
    { id: "thread-routine-sweep" },
  ];
  const runs = new Map([["thread-routine-sweep", [{ id: "run-sweep-1" }]]]);
  const base = { respond: () => null, inspect: () => ({}) };
  return { spend: seedSpend({ base, threads, runs, now }), threads };
};

for (const clock of CLOCKS)
  test(`at ${clock}, this month's turns are in the month and not after now`, () => {
    const now = Date.parse(clock);
    const { spend, threads } = seed(now);
    const turns = [...spend.usage.values()].flatMap((entry) => entry.providerTurns);
    assert.equal(turns.length, 9, "Atlas's six, the sweep and Dev's two");
    for (const turn of turns) {
      const at = Date.parse(turn.startedAt);
      assert.ok(at <= now, `${turn.id} at ${turn.startedAt} is not after ${clock}`);
      assert.equal(turn.startedAt.slice(0, 7), clock.slice(0, 7), `${turn.id} at ${turn.startedAt} is in the month`);
    }
    for (const thread of threads) assert.ok(Date.parse(thread.updatedAt!) <= now, `${thread.id} changed before now`);
  });

test("the older history still reaches back past the month, as Usage and limits shows it", (t) => {
  const before = process.env.KINBOT_FIXTURE_USAGE;
  process.env.KINBOT_FIXTURE_USAGE = "design";
  t.after(() => {
    if (before === undefined) delete process.env.KINBOT_FIXTURE_USAGE;
    else process.env.KINBOT_FIXTURE_USAGE = before;
  });
  const turns = [...seed(Date.parse("2026-12-02T12:00:00Z")).spend.usage.values()].flatMap(
    (entry) => entry.providerTurns,
  );
  const old = turns.filter((turn) => HISTORY.has(turn.id)).map((turn) => turn.startedAt.slice(0, 10));
  assert.deepEqual(old.toSorted(), ["2026-11-23", "2026-11-24", "2026-11-24"]);
});
